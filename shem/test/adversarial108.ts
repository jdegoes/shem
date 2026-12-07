/**
 * Adversarial regressions, pass 108: each check is a bug found by the generators of pass 108
 * (`test/properties/faults.ts`: generated programs under combined faults) and each fails before its fix.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Logger, Schema } from "effect"
import { Actor, Child, ShemProvider, TestRuntime, Timer } from "../src/shem/index.js"
import { LocalSystem } from "../src/shem/internal/local.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])
/** A store in this process (kept across providers), with a hook on every save. */
const mapStore = (onSave: (id: string, v: string) => "refuse" | "drop" | undefined = () => undefined) => {
  const m = new Map<string, string>()
  return {
    map: m,
    store: {
      save: (id: string, v: string) => { const how = onSave(id, v); if (how === "refuse") throw new Error(`the store is full (${id})`); if (how !== "drop") m.set(id, v) },
      load: (id: string) => m.get(id), remove: (id: string) => { if (onSave(id, "") !== "drop") m.delete(id) }, ids: () => [...m.keys()],
      saveClients: () => {}, loadClients: () => undefined
    }
  }
}

// ---------------------------------------------------------------- ADV108-1
// A stream's first element is lost when the store refuses the caller's turn that applies it. LocalSystem.deliver
// (internal/local.ts) numbers elements to an actor's request and drops one it already had (`n < got`); it advanced
// `got` (`this.got.set(wire.handle, n + 1)`) before the turn ran, and a refused turn (pass 107: the wire held and
// retried 200 ms later, the actor reloaded from the store) left it advanced. The reload restores `got` from the
// snapshot, which holds no count before the first element, so the retried element 0 was taken for one already had and
// dropped: the caller heard the end without it. Found by faults.ts (`feed` under `refuse` between save and send).
const A1 = Actor.define("adv108a1", { make: { r: Schema.String }, methods: { start: {}, log: { result: Schema.Array(Schema.String) } } })
const B1 = Actor.define("adv108b1", { make: { r: Schema.String }, methods: { feed: { yields: Schema.Number, result: Schema.Number } } })
const a1 = Actor.implement(A1)({
  state: Schema.Array(Schema.String), init: () => [],
  children: { b: Child.many(B1.methods.feed) },
  methods: { start: ({ call }) => [call("b", undefined as never, Actor.upsert(B1)({ r: "x" }))], log: ({ state, succeed }) => [succeed(state)] },
  on: { yielded: { b: ({ state }) => ({ state: [...state, "an element"] }) }, done: { b: ({ state }) => ({ state: [...state, "the end"] }) } }
})
const b1 = Actor.implement(B1)({
  methods: {
    feed: Child.invocation(B1.methods.feed, {
      state: Schema.Number, init: () => 0,
      children: { t: Child.many(Timer.Sleep) },
      on: { start: ({ call }: any) => [call("t", { millis: 30 })], done: { t: ({ state, emit, call, succeed }: any) => state === 0 ? { state: 1, do: [emit(1), call("t", { millis: 30 })] } : [succeed(1)] } }
    } as never)
  } as never
})
const adv1 = Effect.gen(function* () {
  let refuse = true
  const { store } = mapStore((id, v) => { if (refuse && id.startsWith("adv108a1/") && v.includes("an element")) { refuse = false; return "refuse" } return undefined })
  const env = ShemProvider.host(a1, b1).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  const log = yield* Effect.scoped(Effect.provide(Effect.gen(function* () {
    yield* (yield* Actor.client(A1)({ r: "x" })).start()
    yield* Effect.sleep("600 millis")
    return yield* (yield* Actor.client(A1)({ r: "x" })).log()
  }), env))
  assert.ok(!refuse, "the control: the store refused the turn applying the element")
  assert.deepEqual(log, ["an element", "the end"], "the element whose turn the store refused (retried) was dropped as one already had")
}) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV108-2, ADV108-3: an interrupted sleep's timer
// On memory and SQLite an interrupted sleep's timer stays: ActorHost (internal/host.ts) drops the request (`endOn`,
// `crashed`: "Shem's own, a creation or a sleep, is no call: nothing runs to interrupt, so nothing is sent") but
// nothing tells the provider, so LocalSystem keeps the `~timer/` entry in the store and its timeout armed until the
// time falls due (a `Timer.Sleep` of 1e9 ms: 11 days, re-armed at every restart), while TestRuntime forgets it
// (runtime.ts: `this.timers.delete`). Every interrupted long sleep leaked one store entry. Found by faults.ts's "no
// leaked store entry once quiescent" (the `cancel` step, and `hold` once A's root interrupts it).
const N = Actor.define("adv108nap", { methods: { nap: {}, stop: {}, open: { result: Schema.Number } } })
const nap = Actor.implement(N)({
  children: { z: Child.one(Timer.Sleep) },
  methods: {
    nap: ({ call }) => [call("z", { millis: 1e9 })],
    stop: ({ children, interrupt }) => children.z ? [interrupt(children.z)] : [],
    open: ({ children, succeed }) => [succeed(children.z ? 1 : 0)]
  }
})
const timerEntries = (m: Map<string, string>) => [...m.keys()].filter((k) => k.startsWith("~timer/")).length
const adv2 = Effect.gen(function* () {
  const { map, store } = mapStore()
  const env = ShemProvider.host(nap).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  const got = yield* Effect.scoped(Effect.provide(Effect.gen(function* () {
    const c = yield* Actor.client(N)()
    yield* c.nap()
    const set = timerEntries(map)
    yield* c.stop()
    yield* Effect.sleep("50 millis")
    return { set, open: yield* c.open(), left: timerEntries(map) }
  }), env))
  // (TestRuntime, the reference: an interrupted timer is gone)
  const rt = new TestRuntime().register(nap)
  rt.invoke(Actor.upsert(N)(), N.methods.nap, undefined as never); rt.run()
  rt.invoke(Actor.upsert(N)(), N.methods.stop, undefined as never); rt.run()
  assert.deepEqual({ ...got, runtime: rt.timers.size }, { set: 1, open: 0, left: 0, runtime: 0 }, "an interrupted sleep's timer stayed in the store (and armed) until it fell due")
}) as unknown as Effect.Effect<void, unknown, never>
// ADV108-3: the same leak across a crash: the turn interrupting the sleep is saved, and the process dies before the
// timer's entry is removed (faults.ts: `restart` between save and send). The entry, reloaded, was kept until due.
const adv3 = Effect.gen(function* () {
  let dead = false, arm = false
  const { map, store } = mapStore((id) => { if (dead) return "drop"; if (arm && id.startsWith("adv108nap/")) { dead = true } return undefined })
  const env = () => ShemProvider.host(nap).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  yield* Effect.scoped(Effect.provide(Effect.gen(function* () {
    const c = yield* Actor.client(N)()
    yield* c.nap()
    arm = true
    yield* c.stop()
  }), env()))
  assert.ok(dead, "the control: the process died just after the interrupting turn's snapshot")
  assert.equal(timerEntries(map), 1, "the control: the timer's entry outlived the process")
  dead = false; arm = false
  const left = yield* Effect.scoped(Effect.provide(Effect.gen(function* () {
    const c = yield* Actor.client(N)()
    const open = yield* c.open()
    yield* Effect.sleep("50 millis")
    return { open, left: timerEntries(map) }
  }), env()))
  assert.deepEqual(left, { open: 0, left: 0 }, "after a restart, the timer of a sleep its actor no longer waits on was kept until due")
}) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV108-4
// A callee keeps the elements it emitted to an actor's request until the caller's snapshot holds them (pass 107:
// LocalSystem's `emitted`, saved with the callee's snapshot), and lets them go when it sends the end. A caller that
// ends the request itself (interrupts it, or its node goes) sends no end back: the callee's `emitted` entry for that
// handle was never removed, and was saved in every later snapshot of the callee, for good. Found by faults.ts's "no
// leaked store entry once quiescent" (a `feed` whose program is interrupted).
const A4 = Actor.define("adv108a4", { methods: { start: {}, log: { result: Schema.Array(Schema.String) } } })
const B4 = Actor.define("adv108b4", { methods: { feed: { yields: Schema.Number, result: Schema.Number } } })
const a4 = Actor.implement(A4)({
  state: Schema.Array(Schema.String), init: () => [],
  children: { b: Child.one(B4.methods.feed) },
  methods: { start: ({ call }) => [call("b", undefined as never, Actor.upsert(B4)())], log: ({ state, succeed }) => [succeed(state)] },
  // (the first element ends the request: the second, already sent, is never held by the caller)
  on: { yielded: { b: ({ state, children, interrupt }) => ({ state: [...state, "an element"], do: state.length === 0 && children.b ? [interrupt(children.b)] : [] }) } }
})
const b4 = Actor.implement(B4)({
  methods: { feed: Child.invocation(B4.methods.feed, { children: { t: Child.one(Timer.Sleep) }, on: { start: ({ emit, call }: any) => [emit(1), emit(2), call("t", { millis: 1e9 })], done: { t: ({ succeed }: any) => [succeed(1)] } } } as never) } as never
})
const adv4 = Effect.gen(function* () {
  const { map, store } = mapStore()
  const env = ShemProvider.host(a4, b4).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  const log = yield* Effect.scoped(Effect.provide(Effect.gen(function* () {
    yield* (yield* Actor.client(A4)()).start()
    yield* Effect.sleep("100 millis")
    return yield* (yield* Actor.client(A4)()).log()
  }), env))
  assert.deepEqual(log, ["an element"], "the control: the caller heard one element and ended the request")
  const snapshot = map.get("adv108b4/upsert:") ?? ""
  assert.ok(snapshot !== "" && !snapshot.includes("\"emitted\""), `the callee's snapshot keeps the elements of an invocation its caller ended: ${snapshot.slice(0, 300)}`)
}) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV108-5
// Pass 107 kept each request's place in its sender's order (LocalSystem's `reqSeq`, since removed with per-sender
// order, decision 293) and each request's element count (`got`); the maps in memory were never emptied: every
// request a long-running provider ever made (each call to an actor or a function) stayed in them, a leak growing with
// the work done. Found by faults.ts's "nothing leaked" check, extended to the system's bookkeeping in memory; the
// element count is still checked.
const P = Actor.define("adv108p", { methods: { ping: { result: Schema.Number } } })
const Q = Actor.define("adv108q", { methods: { go: { argument: Schema.Number, result: Schema.Number }, cut: { result: Schema.Number } } })
const p5 = Actor.implement(P)({ methods: { ping: ({ succeed }) => [succeed(1)] } })
const q5 = Actor.implement(Q)({
  methods: {
    go: Child.invocation(Q.methods.go, {
      state: Schema.Number, init: (n: number) => n, children: { p: Child.one(P.methods.ping) },
      on: { start: ({ call }: any) => [call("p", undefined, Actor.upsert(P)())], done: { p: ({ state, call, succeed }: any) => state > 1 ? { state: state - 1, do: [call("p", undefined, Actor.upsert(P)())] } : [succeed(0)] } }
    } as never),
    // (a request the caller ends itself: a sleep's, interrupted in the turn after)
    cut: Child.invocation(Q.methods.cut, {
      state: Schema.Number, init: () => 0, children: { p: Child.one(P.methods.ping), z: Child.one(Timer.Sleep) },
      on: { start: ({ call }: any) => [call("p", undefined, Actor.upsert(P)()), call("z", { millis: 1e9 })], done: { p: ({ children, interrupt, succeed }: any) => [interrupt(children.z), succeed(1)] } }
    } as never)
  } as never
})
const adv5 = Effect.gen(function* () {
  const { store } = mapStore()
  const sys = new LocalSystem(store)
  sys.register(p5 as never); sys.register(q5 as never)
  const call = (method: string, argument: unknown) => Effect.promise(() => new Promise<void>((done) => { sys.open(Q, Actor.upsert(Q)(), method, argument, `${method}-${argument}`, false, { element: () => {}, end: () => done() }) }))
  yield* call("go", 500)
  yield* call("cut", undefined)
  const kept = (sys as unknown as { got: Map<string, number> })
  sys.stop()
  assert.deepEqual({ got: kept.got.size }, { got: 0 }, "the in-memory bookkeeping kept requests long answered")
}) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV108-6
// A callee numbers the elements it sends an actor's request (pass 107: LocalSystem's `emitted`, `base` plus the
// wires its caller's snapshot does not hold yet) and saves that count with its snapshot, but only while some wire is
// unheld (`save`: `e.wires.length > 0`). Once the caller held them all, a later snapshot of the callee left the entry
// out; reloaded from it (its next turn refused by the store, or a restart), the callee numbered its next element 0
// again, and the caller, past that number, dropped it as one it had. Found while checking pass 107's `emitted` with
// faults.ts (`feed` under `refuse` and `restart`).
const A6 = Actor.define("adv108a6", { methods: { start: {}, log: { result: Schema.Array(Schema.String) } } })
const B6 = Actor.define("adv108b6", { methods: { feed: { yields: Schema.Number, result: Schema.Number } } })
const a6 = Actor.implement(A6)({
  state: Schema.Array(Schema.String), init: () => [],
  children: { b: Child.many(B6.methods.feed) },
  methods: { start: ({ call }) => [call("b", undefined as never, Actor.upsert(B6)())], log: ({ state, succeed }) => [succeed(state)] },
  on: { yielded: { b: ({ state, input }: any) => ({ state: [...state, `element ${String(input.value)}`] }) }, done: { b: ({ state }) => ({ state: [...state, "the end"] }) } }
})
// (an element, a turn that sends none, then a second element and the end)
const b6 = Actor.implement(B6)({
  methods: {
    feed: Child.invocation(B6.methods.feed, {
      state: Schema.Number, init: () => 0, children: { t: Child.many(Timer.Sleep) },
      on: {
        start: ({ emit, call }: any) => ({ state: 0, do: [emit(1), call("t", { millis: 20 })] }),
        done: { t: ({ state, emit, call, succeed }: any) => state === 0 ? { state: 1, do: [call("t", { millis: 20 })] } : { state: 2, do: [emit(2), succeed(2)] } }
      }
    } as never)
  } as never
})
const adv6 = Effect.gen(function* () {
  let refused = 0
  // (refused once: the callee's turn sending its second element and its end, which leaves no invocation)
  const { store } = mapStore((id, v) => id.startsWith("adv108b6/") && v.includes("\"feed\":{}") && refused++ === 0 ? "refuse" : undefined)
  const env = ShemProvider.host(a6, b6).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  const log = yield* Effect.scoped(Effect.provide(Effect.gen(function* () {
    yield* (yield* Actor.client(A6)()).start()
    yield* Effect.sleep("600 millis")
    return yield* (yield* Actor.client(A6)()).log()
  }), env))
  assert.ok(refused > 0, "the control: the store refused the turn sending the second element")
  assert.deepEqual(log, ["element 1", "element 2", "the end"], "the element a reloaded callee sent after its caller held the earlier ones was dropped as one already had")
}) as unknown as Effect.Effect<void, unknown, never>

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV108-1 memory/SQLite providers: an element whose turn the store refused is applied when retried, not dropped as one already had", adv1)
  yield* check("ADV108-2 memory/SQLite providers: an interrupted sleep's timer leaves the store, as on TestRuntime", adv2)
  yield* check("ADV108-3 memory-durable/SQLite: after a restart, the timer of a sleep its actor no longer waits on is forgotten", adv3)
  yield* check("ADV108-4 memory/SQLite providers: a callee lets go of the elements of an invocation its caller ended", adv4)
  yield* check("ADV108-6 memory/SQLite providers: a callee reloaded after its caller held its elements numbers the next one on, not from 0", adv6)
  yield* check("ADV108-5 memory/SQLite providers: the system's bookkeeping lets go of each request once it is answered or ended", adv5)
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
