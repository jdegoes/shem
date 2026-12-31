/**
 * The output gate on Effect Cluster (shem-cluster.ts, `gateOf`), as `code/shem/test/output-gate.ts` checks it on the
 * memory provider: one law on every provider (decision 391). Each check runs Cluster's provider (Effect's in-process
 * test runner) over a store that holds a chosen write until the check lets it complete, or fail:
 * - CG-2: a turn whose suspended save dies is refused, nothing of it out, and runs again (its message delivered
 *   again, decision 481): its caller hears the run that was saved, applied once, as on memory;
 * - CG-3: as CG-2, refused by a typed failure (a fencing store's `Fenced`), and refused at once (the store's write
 *   failing as it runs) rather than late;
 * - CG-5: an entry point that writes before it answers (`Actor.create`, `submit`) answers once its write is made, and
 *   fails, with nothing started or applied, if it is refused late (its send went all the same: a refusal of the
 *   provider's own write was only a defect).
 * - CG-6: a turn that reads a value another gate's write still waits to make (`Store.waiting`: a store that shows its
 *   waiting writes) waits on that write, and is refused if it is refused, then runs again on what the store holds; it
 *   was applied on the value the store never held, and answered before that write was made (the judge's item 4);
 * - CG-7: the process's lease (`~owner/`, renewed while a call from Effect code waits), its renewal refused late, is
 *   renewed again at the next round: a renewal read while still waiting, then refused, made the next look find the
 *   store's value other than the lease's, and the lease was taken for lost and never renewed again (its calls fenced
 *   once it aged out), the judge's item 4;
 * - CG-8: the provider's own readers act on no value still waiting to be written (`Store.waiting`), each seen through
 *   its testing hook (`readActed`) with a write of another gate held, then refused: the lease watch counts no waiting
 *   value as a renewal, a caller's read wakes no actor on a waiting room mark, and hosting a type wakes no actor whose
 *   snapshot (its outbox) is still waiting (each was acted on, then refused: a renewal, a wake-up, sends that never
 *   were), the judge's item 4. Each also checks its path is reached: on a value made, it acts.
 * - CU: a call whose turn the store keeps refusing, on memory, SQLite and Cluster alike: past `RefusedTurnWait` (not
 *   before) its caller hears `Unavailable` (`StoreRefused`, `ran: true`), the message is still tried, and a store that
 *   then recovers applies the turn exactly once, before a later message sent while it still refused (decision 481).
 * - CP: the same refused turn on memory, SQLite and Cluster (decision 391: one law), refused once, at once or late,
 *   heard by Effect code (the relay's own turn refused) or by an actor (the sink's turn of the relay's request
 *   refused): on each the turn runs again and its caller hears the saved run, its request applied once, the same on all
 *   three (memory and SQLite ended the call interrupted while Cluster delivered it again, decision 481).
 * - CG-9: a held write of one actor holds no send of another actor (ticket 305): each send waits for its own entity's
 *   gate, not for every write in the process.
 * Each check runs in a process of its own, killed past 10 s (CU: past its derived waits and the hang guard). Prints `ok - <name>` or `not ok - <name>`; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { Context, Duration, Effect, Exit, Fiber, Layer, Logger, Schema } from "effect"
import * as Ch from "effect/Channel"
import { TestRunner } from "effect/cluster"
import { Actor, Call, Method, ShemProvider, Timer } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { tempDir } from "./temp.js"
import { CU_WAIT, cuLimit, HANG_GUARD_MS, loopNow, retryDelays } from "./cu-bounds.js"

let failed = false
/** Each check bounded (10 s, against a few hundred ms needed): run in a fiber of its own, and given up on, not awaited,
 *  past its bound, so one that hangs (a gate that never opens, a provider that does not stop) fails alone and the file
 *  goes on to the next. */
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit: Duration.Input = "10 seconds", hung: () => string | undefined = () => undefined) => Effect.gen(function* () {
  const saved = { log: console.log, error: console.error }
  const fiber = yield* Effect.forkDetach(Effect.suspend(() => body))
  const exit = yield* Effect.timeoutOption(Fiber.await(fiber), limit)
  Object.assign(console, saved)
  if (exit._tag === "None") { failed = true; fiber.interruptUnsafe(); console.log(`not ok - ${name}\n  did not end within ${String(limit)}`); return }
  // (a run the hang guard ended prints no line of its own: the guard's says it, test/output-gate.ts's child)
  if (Exit.isSuccess(exit.value)) { if (hung() === undefined) console.log(`ok - ${name}`) }
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.value.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])
const silently = <A, E, R>(e: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error }
  console.log = () => {}; console.error = () => {}
  return Effect.ensuring(e, Effect.sync(() => { Object.assign(console, saved) }))
})

/** A refusal a fencing store gives: a typed failure, not a defect. */
class Fenced extends Error { override readonly name = "Fenced" }

/**
 * A memory store whose writes complete at once, unless `hold` picks one: that write suspends until `release` lets it
 * complete (made, then done) or fail; `delay` suspends every write for that many milliseconds. It counts the writes in
 * flight (never more than one, if the system keeps the one-writer order) and records each write made, in order.
 */
const storeOf = () => {
  const m = new Map<string, string>()
  let clients: string | undefined
  const st = {
    hold: undefined as ((key: string) => boolean) | undefined,
    held: [] as Array<{ readonly key: string; readonly release: (how: "made" | "die" | "fenced") => void }>,
    delay: undefined as (() => number) | undefined,
    /** A write refused at once (its Effect fails as it runs, never suspending). */
    refuseNow: undefined as ((key: string) => boolean) | undefined,
    inFlight: 0, maxInFlight: 0,
    made: [] as Array<string>
  }
  const write = (key: string, make: () => void): Effect.Effect<void, unknown> => Effect.suspend(() => {
    const done = () => { make(); st.made.push(key) }
    if (st.refuseNow?.(key)) return Effect.die(new Error(`the store refused ${key}`))
    if (st.hold?.(key)) {
      st.hold = undefined
      return Effect.callback<void, unknown>((resume) => {
        st.inFlight++; st.maxInFlight = Math.max(st.maxInFlight, st.inFlight)
        st.held.push({ key, release: (how) => {
          st.inFlight--
          if (how === "made") { done(); resume(Effect.void) }
          else resume(how === "die" ? Effect.die(new Error(`the store refused ${key}`)) : Effect.fail(new Fenced(`fenced: ${key}`)))
        } })
      })
    }
    const delay = st.delay?.()
    if (delay === undefined) { done(); return Effect.void }
    return Effect.callback<void, unknown>((resume) => {
      st.inFlight++; st.maxInFlight = Math.max(st.maxInFlight, st.inFlight)
      setTimeout(() => { st.inFlight--; done(); resume(Effect.void) }, delay)
    })
  })
  const store: ShemProvider.Store["Service"] = {
    save: (k, v) => write(k, () => { m.set(k, v) }),
    load: (k) => m.get(k),
    ids: () => [...m.keys()],
    remove: (k) => write(k, () => { m.delete(k) }),
    // (the protocol guard's record, written by swap: never held or refused here)
    swap: (k, e, n) => Effect.sync(() => { if (m.get(k) !== e) return false; if (n === undefined) m.delete(k); else m.set(k, n); return true }),
    saveClients: (j) => write("~clients", () => { clients = j }),
    loadClients: () => clients
  }
  return { m, st, store }
}

// A sink that totals what it is sent, and a relay that bumps its own count or passes a number on to the sink.
const Sink = Actor.define("ogsink", { make: { s: Schema.String }, methods: { note: { argument: { n: Schema.Number }, result: Schema.Number }, total: { result: Schema.Number } } })
const sink = Actor.implement(Sink)({
  state: Schema.Number,
  methods: { note: ({ state, argument, succeed }) => ({ state: state + argument.n, do: [succeed(state + argument.n)] }), total: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 0 }) }
})
const Relay = Actor.define("ogrelay", { make: { r: Schema.String }, methods: { bump: { argument: { n: Schema.Number }, result: Schema.Number }, pass: { argument: { n: Schema.Number }, result: Schema.Number } } })
const relay = Actor.implement(Relay)({
  state: Schema.Number,
  methods: {
    bump: ({ state, argument, succeed }) => ({ state: state + argument.n, do: [succeed(state + argument.n)] }),
    pass: Method.implement(Relay.methods.pass)({
      calls: { s: Call.one(Sink.methods.note) },
      on: {
        start: ({ argument, request }) => [request.s({ n: argument.n }, Actor.idFor(Sink)({ s: "one" }))],
        response: { s: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : [] }
      }
    })
  },
  on: { start: () => ({ state: 0 }) }
})

// An actor whose handler records each call (outside its state: what ran, not what was saved), to see that no handler
// starts while a write is in flight.
const ran: Array<string> = []
const Rec = Actor.define("ogrec", { make: { k: Schema.String }, methods: { mark: { argument: { n: Schema.Number }, result: Schema.Number } } })
const rec = Actor.implement(Rec)({
  state: Schema.Number,
  methods: { mark: ({ state, argument, succeed }) => { ran.push(`mark ${argument.n}`); return { state: state + 1, do: [succeed(state + 1)] } } },
  on: { start: () => ({ state: 0 }) }
})

// An actor whose call waits a while (a timer): a call from Effect code in flight, so its process keeps a lease.
const Slow = Actor.define("ogslow", { methods: { wait: { argument: { ms: Schema.Number }, result: Schema.Number } } })
const slow = Actor.implement(Slow)({
  methods: {
    wait: Method.implement(Slow.methods.wait)({
      calls: { z: Call.one(Timer.Sleep) },
      on: { start: ({ argument, request }) => [request.z({ millis: argument.ms })], response: { z: ({ succeed }) => [succeed(1)] } }
    })
  }
})

// A streaming method: a call from Effect code whose caller reads elements (`readSome`).
const Tick = Actor.define("ogtick", { methods: { count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String } } })
const tick = Actor.implement(Tick)({
  methods: { count: Method.implement(Tick.methods.count)({ on: { start: ({ argument, emit, succeed }) => [...Array.from({ length: argument.to }, (_, i) => emit(i + 1)), succeed("done")] } }) }
})
/** What the provider acted on that it read outside an entity (its testing hook, `readActed`). */
const acted: Array<{ readonly what: string; readonly entry: string; readonly value: string | undefined }> = []
;(globalThis as { [k: symbol]: unknown })[Symbol.for("shem/cluster/testing")] = {
  readActed: (what: string, entry: string, value: string | undefined) => { acted.push({ what, entry, value }) }
}

type Env = { readonly run: <A>(e: Effect.Effect<A, unknown, any>) => Effect.Effect<A, unknown> }
/** Cluster's provider over `store` (in a scope the caller closes), and a way to run client code in it. */
const provider = (store: ShemProvider.Store["Service"]) => Effect.map(
  Layer.build(ShemProvider.host(relay, sink, rec, slow, tick).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet)) as unknown as Layer.Layer<never>),
  (ctx): Env => ({ run: (e) => Effect.provide(e, ctx) as Effect.Effect<never, unknown> }))
/** Until `cond` holds (each look a turn of the event loop apart), or fail after `ms`. */
const until = (cond: () => boolean, what: string, ms = 5_000) => Effect.gen(function* () {
  const end = Date.now() + ms
  while (!cond()) {
    if (Date.now() > end) return yield* Effect.die(new Error(`waited ${ms} ms for ${what}`))
    yield* Effect.sleep(1)
  }
})
/** Time for anything not held to have gone out (a gate that leaks would leak by then). */
const meanwhile = Effect.sleep(50)
const isKey = (prefix: string, name: string) => (k: string) => k.startsWith(prefix) && k.includes(name)
const running = (f: Fiber.Fiber<unknown, unknown>) => f.pollUnsafe() === undefined

// ---------------------------------------------------------------- CG-2, CG-3
const refused = (how: "die" | "fenced" | "now") => silently(Effect.scoped(Effect.gen(function* () {
  const { m, st, store } = storeOf()
  const env = yield* provider(store)
  const one = Actor.client(Relay)({ r: "one" }), s = Actor.client(Sink)({ s: "one" })
  assert.equal(yield* env.run(one.bump({ n: 2 })), 2)
  assert.equal(yield* env.run(s.total()), 0)
  const self = [...m.keys()].find(isKey("ogrelay/", "one"))!
  const relayBefore = m.get(self)
  // (refused once: at once, the store's write failing as it runs; or late, held, then failed)
  let refusedOnce = false
  if (how === "now") st.refuseNow = (k) => !refusedOnce && k === self && (refusedOnce = true)
  else st.hold = (k) => k === self
  const pass = yield* Effect.forkDetach(env.run(one.pass({ n: 7 })))
  if (how === "now") yield* until(() => refusedOnce, "the refused save")
  else {
    yield* until(() => st.held.length === 1, "the held save")
    yield* meanwhile
    assert.ok(running(pass), "the caller heard of the turn while its write was in flight")
    st.held.shift()!.release(how)
  }
  // (nothing of the refused run out: its request did not reach the sink, its snapshot is not stored)
  assert.equal(m.get(self), relayBefore, "the refused turn's snapshot was stored")
  // (run again: the caller hears the run that was saved, its request sent and applied once)
  const exit = yield* Fiber.await(pass)
  assert.ok(Exit.isSuccess(exit) && exit.value === 7, `the caller of a refused turn heard ${String(exit)}, not the run again's 7`)
  assert.equal(yield* env.run(s.total()), 7, "the refused turn's request was applied other than once")
  assert.equal(yield* env.run(one.bump({ n: 1 })), 3, "the relay's state is not its last saved turn's")
})))

// ---------------------------------------------------------------- CG-5
const cg5 = (op: "create" | "submit", how: "made" | "die") => silently(Effect.scoped(Effect.gen(function* () {
  const { m, st, store } = storeOf()
  const env = yield* provider(store)
  const one = Actor.client(Relay)({ r: "one" })
  assert.equal(yield* env.run(one.bump({ n: 0 })), 0)
  st.hold = op === "create" ? (k) => k.startsWith("~created/ogsink/") : (k) => k.startsWith("~callee/")
  const started = yield* Effect.forkDetach(env.run(op === "create" ? Effect.asVoid(Actor.create(Sink)({ s: "made" })) : Effect.asVoid(one.bump.submit({ n: 10 }))))
  yield* until(() => st.held.length === 1, "the held write")
  yield* meanwhile
  assert.ok(running(started), `the ${op} answered before its write was made`)
  st.held.shift()!.release(how)
  const exit = yield* Fiber.await(started)
  if (how === "made") assert.ok(Exit.isSuccess(exit), `the ${op} whose write was made failed: ${String(exit)}`)
  else assert.ok(Exit.isFailure(exit) && !Exit.hasInterrupts(exit), `the ${op} whose write was refused answered ${String(exit)}, not its refusal`)
  yield* Effect.sleep(300)
  const now = yield* env.run(one.bump({ n: 0 }))
  if (op === "submit") assert.equal(now, how === "made" ? 10 : 0, how === "made" ? "the submit was not applied" : "the submit whose write was refused was applied")
  else assert.equal([...m.keys()].filter((k) => k.startsWith("ogsink/")).length, how === "made" ? 1 : 0, how === "made" ? "the created actor did not start" : "the actor whose creation was refused started")
})))

// ---------------------------------------------------------------- CG-6
/** A memory store that shows its writes still waiting (as Cluster's SQLite store does, its overlay): `hold` picks one,
 *  which `load` and `ids` read at once, and `waiting` gives until `release` makes or refuses it. */
const showingStore = () => {
  const m = new Map<string, string>()
  const pending = new Map<string, { readonly value: string; readonly waiters: Array<(ok: boolean) => void> }>()
  const st = { hold: undefined as ((key: string) => boolean) | undefined, held: [] as Array<(how: "made" | "die") => void>, made: [] as Array<string>, onSave: undefined as ((key: string) => void) | undefined }
  const store: ShemProvider.Store["Service"] = {
    save: (k, v) => Effect.suspend(() => {
      st.onSave?.(k)
      if (!st.hold?.(k)) { m.set(k, v); st.made.push(k); return Effect.void }
      st.hold = undefined
      const p = { value: v, waiters: [] as Array<(ok: boolean) => void> }
      pending.set(k, p)
      return Effect.callback<void, unknown>((resume) => {
        st.held.push((how) => {
          if (pending.get(k) === p) pending.delete(k)
          if (how === "made") m.set(k, v)
          for (const w of p.waiters.splice(0)) w(how === "made")
          resume(how === "made" ? Effect.void : Effect.die(new Error(`the store refused ${k}`)))
        })
      })
    }),
    load: (k) => pending.has(k) ? pending.get(k)!.value : m.get(k),
    ids: () => [...new Set([...m.keys(), ...pending.keys()])],
    remove: (k) => Effect.sync(() => { m.delete(k) }),
    swap: (k, e, n) => Effect.sync(() => { if (m.get(k) !== e) return false; if (n === undefined) m.delete(k); else m.set(k, n); return true }),
    saveClients: () => Effect.void,
    loadClients: () => undefined,
    waiting: (k) => {
      const p = pending.get(k)
      return p === undefined ? undefined : Effect.callback<void, unknown>((resume) => { p.waiters.push((ok) => resume(ok ? Effect.void : Effect.die(new Error(`the store refused ${k}`)))) })
    }
  }
  return { m, st, store }
}
const cg6 = silently(Effect.scoped(Effect.gen(function* () {
  const { m, st, store } = showingStore()
  const env = yield* provider(store)
  const one = Actor.client(Relay)({ r: "one" }), two = Actor.client(Relay)({ r: "two" })
  assert.equal(yield* env.run(one.bump({ n: 5 })), 5)
  const oneKey = [...m.keys()].find(isKey("ogrelay/", "one"))!
  // (another gate's write of the actor "two"'s snapshot, held: its state 5, never stored, as a write the store refuses)
  const twoKey = oneKey.replace("one", "two")
  st.hold = (k) => k === twoKey
  Effect.runFork(Effect.ignore(store.save(twoKey, m.get(oneKey)!)))
  assert.equal(store.load(twoKey), m.get(oneKey), "the store does not show its waiting write")
  // (a turn of "two" reads it, as it starts: it waits on the write)
  const bump = yield* Effect.forkDetach(env.run(two.bump({ n: 1 })))
  yield* meanwhile
  assert.ok(running(bump), "a turn that read a value still waiting to be written answered before the write was made")
  st.held.shift()!("die")
  // (refused: the turn read a value the store never held, so it is refused and runs again on what the store holds)
  const exit = yield* Fiber.await(bump)
  assert.ok(Exit.isSuccess(exit) && exit.value === 1, `the turn on a refused write's value answered ${String(exit)}, not 1 (run again on what the store holds)`)
  assert.equal(yield* env.run(two.bump({ n: 0 })), 1)
})))

// ---------------------------------------------------------------- CG-7
const cg7 = silently(Effect.scoped(Effect.gen(function* () {
  const { st, store } = showingStore()
  const env = yield* provider(store)
  const call = yield* Effect.forkDetach(env.run(Actor.client(Slow)().wait({ ms: 8_000 })))
  const owner = (k: string) => k.startsWith("~owner/")
  yield* until(() => st.made.some(owner), "the lease's first write")
  // (a renewal, held, then refused)
  st.hold = owner
  yield* until(() => st.held.length === 1, "a renewal", 3_000)
  st.held.shift()!("die")
  const after = st.made.length
  // (renewed again within two rounds)
  yield* until(() => st.made.slice(after).some(owner), "a renewal after the refused one", 2_500)
  assert.ok(running(call), "the call in flight ended")
})))

// ---------------------------------------------------------------- CG-8
const cg8 = (reader: "lease" | "room" | "stored") => silently(Effect.scoped(Effect.gen(function* () {
  const { m, st, store } = showingStore()
  acted.length = 0
  const plant = (k: string, v: string) => { st.hold = (x) => x === k; Effect.runFork(Effect.ignore(store.save(k, v))) }
  if (reader === "stored") {
    // (two stored actors whose outbox holds a send: one made, one still waiting, as hosting the type finds them)
    const host = yield* Effect.scoped(Effect.gen(function* () {
      const env = yield* provider(store)
      assert.equal(yield* env.run(Actor.client(Relay)({ r: "one" }).bump({ n: 1 })), 1)
      return JSON.parse(m.get([...m.keys()].find(isKey("ogrelay/", "one"))!)!) as { readonly host: unknown }
    }))
    const saved = (id: string) => JSON.stringify({ v: 2, host: host.host, seen: [], out: [{ id, to: { kind: "void" }, wire: { t: "end", handle: id, toCaller: true } }] })
    const madeKey = "ogrelay/made-og8", waitingKey = "ogrelay/waiting-og8"
    m.set(madeKey, saved("og8-made"))
    plant(waitingKey, saved("og8-waiting"))
    yield* provider(store)
    yield* until(() => acted.some((a) => a.entry === madeKey), "the made actor woken")
    yield* meanwhile
    assert.ok(!acted.some((a) => a.entry === waitingKey), "an actor whose snapshot was still waiting was woken to send its outbox")
    st.held.shift()!("die")
    yield* meanwhile
    assert.ok(!acted.some((a) => a.entry === waitingKey))
    return
  }
  const env = yield* provider(store)
  if (reader === "lease") {
    // (a call from Effect code in flight: its process's lease, watched by its record's entity)
    const call = yield* Effect.forkDetach(env.run(Actor.client(Slow)().wait({ ms: 8_000 })))
    yield* until(() => acted.some((a) => a.what === "lease seen"), "the lease seen")
    const key = acted.find((a) => a.what === "lease seen")!.entry
    // (a renewal of another gate's held: the watch, looking each second, must not count it)
    plant(key, "og8-never-stored")
    yield* Effect.sleep(2_500)
    assert.ok(!acted.some((a) => a.value === "og8-never-stored"), "the lease watch counted a value still waiting as a renewal")
    st.held.shift()!("die")
    yield* Effect.sleep(1_200)
    assert.ok(!acted.some((a) => a.value === "og8-never-stored"), "the lease watch counted a refused renewal")
    assert.ok(running(call))
    return
  }
  // (room: as the caller saves what it has read, another gate's room mark for the call, waiting; then once made)
  const mark = (h: string, token: string) => JSON.stringify({ actor: "ogtick", key: "", token, sent: { n: 0, chars: 0 }, need: { count: 1, chars: 1 } })
  let planted = 0
  st.onSave = (k) => {
    if (!k.startsWith("~read/") || planted > 0) return
    planted++
    const h = k.slice("~read/".length)
    plant(`~roomwait/${h}`, mark(h, "og8-waiting"))
  }
  assert.deepEqual(Array.from(yield* env.run(Ch.runCollect(Actor.client(Tick)().count({ to: 3 })))), [1, 2, 3])
  assert.ok(planted > 0, "the caller saved no read")
  assert.ok(!acted.some((a) => a.what === "room woken"), "a caller's read woke an actor on a room mark still waiting")
  st.held.shift()!("die")
  // (the path reached: a mark made wakes)
  st.onSave = (k) => {
    if (!k.startsWith("~read/") || planted > 1) return
    planted++
    m.set(`~roomwait/${k.slice("~read/".length)}`, mark(k, "og8-made"))
  }
  assert.deepEqual(Array.from(yield* env.run(Ch.runCollect(Actor.client(Tick)().count({ to: 3 })))), [1, 2, 3])
  assert.ok(acted.some((a) => a.what === "room woken" && a.value?.includes("og8-made")), "a caller's read woke no actor on a room mark made: the path is not reached")
  assert.ok(!acted.some((a) => a.value?.includes("og8-waiting")))
})))

// ---------------------------------------------------------------- CP
type Where = "memory" | "SQLite" | "Cluster"
/** `inner` refusing its first write that `pick` matches, once: at once (failing as it runs), or late (held, then
 *  failed); `refused` once it has been. */
const refusingOnce = (inner: ShemProvider.Store["Service"], pick: (key: string) => boolean, late: boolean) => {
  const st = { armed: false, refused: false }
  const guard = (key: string, write: Effect.Effect<void, unknown>): Effect.Effect<void, unknown> => Effect.suspend(() => {
    if (!st.armed || st.refused || !pick(key)) return write
    st.refused = true
    const no = Effect.die(new Error(`the store refused ${key}`))
    return late ? Effect.andThen(Effect.sleep(20), no) : no
  })
  const store: ShemProvider.Store["Service"] = {
    ...inner,
    save: (k, v) => guard(k, Effect.suspend(() => inner.save(k, v))),
    ...(inner.remove ? { remove: (k: string) => guard(k, Effect.suspend(() => inner.remove!(k))) } : {})
  }
  return { st, store }
}
/** Over `where`: a turn refused once (`who`'s: the relay's own, heard by Effect code, or the sink's, heard by the
 *  relay), then what its caller heard, the sink's total and the relay's next state. */
const refusedOn = (where: Where, who: "effect" | "actor", late: boolean) => silently(Effect.scoped(Effect.gen(function* () {
  const dir = where === "SQLite" ? tempDir(join(tmpdir(), "shem-cluster-og-")) : undefined
  if (dir !== undefined) yield* Effect.addFinalizer(() => Effect.sync(() => { rmSync(dir, { recursive: true, force: true }) }))
  const inner = dir === undefined ? storeOf().store
    // (built in this case's scope, which it is used in: a store closes with its scope)
    : Context.get(yield* Layer.build(ShemProvider.sqliteStore(join(dir, "shem.db")) as Layer.Layer<ShemProvider.Store>), ShemProvider.Store)
  const { st, store } = refusingOnce(inner, who === "effect" ? isKey("ogrelay/", "one") : isKey("ogsink/", "one"), late)
  const platform = where === "Cluster" ? ShemCluster.provider.pipe(Layer.provide(TestRunner.layer)) : ShemProvider.persistent
  const ctx = yield* Layer.build(ShemProvider.host(relay, sink, rec).pipe(Layer.provideMerge(platform as Layer.Layer<ShemProvider.ShemProvider, never, ShemProvider.Store>), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet)) as unknown as Layer.Layer<never>)
  const run = <A>(e: Effect.Effect<A, unknown, any>) => Effect.provide(e, ctx) as Effect.Effect<A, unknown>
  const one = Actor.client(Relay)({ r: "one" }), s = Actor.client(Sink)({ s: "one" })
  assert.equal(yield* run(one.bump({ n: 2 })), 2)
  assert.equal(yield* run(s.total()), 0)
  st.armed = true
  const heard = yield* Effect.exit(run(one.pass({ n: 7 })))
  assert.ok(st.refused, `${where}: the store never refused the turn`)
  return { heard: Exit.isSuccess(heard) ? heard.value : String(heard), total: yield* run(s.total()), next: yield* run(one.bump({ n: 1 })) }
})))
/** The hang guard's failure: a step silent past `HANG_GUARD_MS`, named by what it waited for. */
class HangGuard extends Error { override readonly name = "HangGuard" }
/** Over `where`: the relay's turn refused, at once, until its caller hears; then the store recovers. What the caller
 *  heard, whether it heard it before RefusedTurnWait, whether the turn was tried after, the relay's next state, and
 *  each retry that came before its derived delay. */
const refusedLong = (where: Where) => silently(Effect.scoped(Effect.gen(function* () {
  const WAIT = CU_WAIT
  const dir = where === "SQLite" ? tempDir(join(tmpdir(), "shem-cluster-og-")) : undefined
  if (dir !== undefined) yield* Effect.addFinalizer(() => Effect.sync(() => { rmSync(dir, { recursive: true, force: true }) }))
  const inner = dir === undefined ? storeOf().store
    // (built in this case's scope, which it is used in: a store closes with its scope)
    : Context.get(yield* Layer.build(ShemProvider.sqliteStore(join(dir, "shem.db")) as Layer.Layer<ShemProvider.Store>), ShemProvider.Store)
  // (recorded: when the store last did anything, for the hang guard; each refusal of the relay's turn, and its first
  // save once the store recovered, for the delays, judged after the fact)
  let refusing = false, active = performance.now(), step = "the provider's start"
  const refusedAt: Array<number> = []
  let recoveredAt: number | undefined, savedAt: number | undefined
  const self = isKey("ogrelay/", "one")
  const touch = <A>(e: Effect.Effect<A, unknown>) => Effect.ensuring(e, Effect.sync(() => { active = performance.now() }))
  const refuse = <A>(k: string, e: () => Effect.Effect<A, unknown>) => Effect.suspend(() => {
    active = performance.now()
    if (refusing && self(k)) { refusedAt.push(loopNow()); return Effect.die(new Error(`the store refused ${k}`)) }
    return Effect.tap(e(), () => Effect.sync(() => { if (self(k) && recoveredAt !== undefined && savedAt === undefined) savedAt = loopNow() }))
  })
  const store: ShemProvider.Store["Service"] = {
    ...inner,
    load: (k: string) => { active = performance.now(); return inner.load(k) },
    save: (k, v) => touch(refuse(k, () => inner.save(k, v))),
    ...(inner.remove ? { remove: (k: string) => touch(refuse(k, () => inner.remove!(k))) } : {})
  }
  // (the hang guard: silence past HANG_GUARD_MS, in whatever step, ends the run as hung, naming the step)
  const guard = Effect.gen(function* () {
    while (performance.now() - active < HANG_GUARD_MS) yield* Effect.sleep(1_000)
    return yield* Effect.die(new HangGuard(`CU (${where}) heard no store operation for ${HANG_GUARD_MS / 60_000} min, waiting for ${step}`))
  })
  const body = Effect.gen(function* () {
    const platform = where === "Cluster" ? ShemCluster.provider.pipe(Layer.provide(TestRunner.layer)) : ShemProvider.persistent
    const ctx = yield* Layer.build(ShemProvider.host(relay, sink, rec).pipe(Layer.provideMerge(platform as Layer.Layer<ShemProvider.ShemProvider, never, ShemProvider.Store>), Layer.provide(Layer.succeed(ShemProvider.Store, store)),
      Layer.provide(Layer.succeed(ShemProvider.RefusedTurnWait, `${WAIT} millis`)), Layer.provide(quiet)) as unknown as Layer.Layer<never>)
    const run = <A>(e: Effect.Effect<A, unknown, any>) => Effect.provide(e, ctx) as Effect.Effect<A, unknown>
    const one = Actor.client(Relay)({ r: "one" })
    step = "the relay's first call"
    assert.equal(yield* run(one.bump({ n: 2 })), 2)
    refusing = true
    step = "its caller to hear Unavailable"
    const began = Date.now()
    const exit = yield* Effect.exit(run(one.bump({ n: 5 })))
    const waited = Date.now() - began
    const u = Exit.isFailure(exit) ? exit.cause.reasons.map((r) => (r as { defect?: unknown }).defect).find((d): d is ShemProvider.Unavailable => d instanceof ShemProvider.Unavailable) : undefined
    const told = refusedAt.length
    // (still tried after its caller heard: no time bound of its own, only the hang guard's)
    step = "a try after the caller heard Unavailable"
    while (refusedAt.length <= told) yield* Effect.sleep(1)
    // (a later message, sent while the store still refuses: it lands after the refused one, never first)
    const later = yield* Effect.forkDetach(run(one.bump({ n: 1 })))
    const before = refusedAt.length
    step = "two tries while the later message waits"
    while (refusedAt.length <= before + 1) yield* Effect.sleep(1)
    recoveredAt = performance.now()
    refusing = false
    step = "the refused turn applied, then the later message"
    const next = yield* Fiber.await(later)
    // (after the fact: each retry at least its derived delay after the refusal before it; the recovery's save, the
    // retry after the last refusal, too)
    const delays = retryDelays(where, WAIT, refusedAt.length)
    const tries = savedAt === undefined ? refusedAt : [...refusedAt, savedAt]
    const soon = tries.slice(1).flatMap((t, i) => t - tries[i]! < delays[i]! ? [`retry ${i + 1}: ${Math.round(t - tries[i]!)} ms after the refusal before it, its delay ${delays[i]} ms`] : [])
    return {
      heard: u === undefined ? String(exit) : { reason: u.reason._tag, ran: u.ran, kind: u.kind, name: u.name },
      early: waited < WAIT ? waited : false, triedAfter: true, next: Exit.isSuccess(next) ? next.value : String(next),
      soon: soon.length === 0 ? false : `the gap is at least delay(i): ${soon.join("; ")}`
    }
  })
  return yield* Effect.raceFirst(body, guard)
})))
const cu = Effect.gen(function* () {
  const seen: Array<readonly [Where, unknown]> = []
  for (const where of ["memory", "SQLite", "Cluster"] as const) seen.push([where, yield* refusedLong(where)])
  for (const [where, o] of seen) assert.deepEqual(o, { heard: { reason: "StoreRefused", ran: true, kind: "actor", name: "ogrelay" }, early: false, triedAfter: true, next: 8, soon: false }, `${where}: ${JSON.stringify(o)} (all: ${JSON.stringify(seen)})`)
})
const cp = (who: "effect" | "actor", late: boolean) => Effect.gen(function* () {
  const seen: Array<readonly [Where, unknown]> = []
  for (const where of ["memory", "SQLite", "Cluster"] as const) seen.push([where, yield* refusedOn(where, who, late)])
  for (const [where, o] of seen) assert.deepEqual(o, { heard: 7, total: 7, next: 3 }, `${where}: ${JSON.stringify(o)} (all: ${JSON.stringify(seen)})`)
})

// ---------------------------------------------------------------- CG-9
/** Ticket 305: a held write of one actor holds no send of another. Relay `a`'s snapshot write held, relay `b`'s call of
 *  the sink (its request out, the sink's reply back, its own answer to its caller: sends of other entities' gates)
 *  answers within PROMPT while `a`'s write still waits, and `a`'s own caller hears nothing until it is made. When the
 *  gate was process-wide (every send waited for every write in flight in the process), `b` waited on `a`'s write. */
const PROMPT = 2_000
const cg9 = silently(Effect.scoped(Effect.gen(function* () {
  const { m, st, store } = storeOf()
  const env = yield* provider(store)
  const a = Actor.client(Relay)({ r: "a" }), b = Actor.client(Relay)({ r: "b" }), s = Actor.client(Sink)({ s: "one" })
  assert.equal(yield* env.run(a.bump({ n: 1 })), 1)
  assert.equal(yield* env.run(b.bump({ n: 1 })), 1)
  assert.equal(yield* env.run(s.total()), 0)
  const selfA = [...m.keys()].find(isKey("ogrelay/", "a"))!
  st.hold = (k) => k === selfA
  const held = yield* Effect.forkDetach(env.run(a.bump({ n: 1 })))
  yield* until(() => st.held.length === 1, "a's held save")
  // (b's call forked and looked at, never interrupted: a call held at the gate is not cut, only judged late)
  const pass = yield* Effect.forkDetach(env.run(b.pass({ n: 5 })))
  const end = Date.now() + PROMPT
  while (running(pass) && Date.now() < end) yield* Effect.sleep(5)
  const late = running(pass), heldEarly = !running(held)
  // (a's write let go before any verdict, so a failing check still closes its provider, which waits for that write)
  st.held.shift()!.release("made")
  assert.ok(!late, `b's call of the sink did not answer within ${PROMPT} ms while a's write was held: a send of b waited on a's write`)
  const passed = yield* Fiber.await(pass)
  assert.ok(Exit.isSuccess(passed) && passed.value === 5, `b's call answered ${String(passed)}, not 5`)
  assert.ok(!heldEarly, "a's caller heard its turn while its write was still held")
  const exit = yield* Fiber.await(held)
  assert.ok(Exit.isSuccess(exit) && exit.value === 2, `a's turn answered ${String(exit)}, not 2, once its write was made`)
  assert.equal(yield* env.run(s.total()), 5, "b's request was applied other than once")
})))

const checks: ReadonlyArray<readonly [string, Effect.Effect<void, unknown, never>, number?]> = [
  ["CG-2 a suspended save that dies refuses the turn, nothing of it out; it runs again, its caller hearing the saved run", refused("die")],
  ["CG-3 a suspended save refused by a typed failure (Fenced) refuses the turn alike; it runs again, heard once", refused("fenced")],
  ["CG-3 a save refused at once refuses the turn alike; it runs again, its caller hearing the saved run", refused("now")],
  ...(["create", "submit"] as const).flatMap((op) => (["made", "die"] as const).map((how) =>
    [`CG-5 a ${op} whose write suspends answers once it is ${how === "made" ? "made" : "refused (failing)"}`, cg5(op, how)] as const)),
  ["CG-8 the lease watch counts no renewal still waiting to be written, nor one refused", cg8("lease")],
  ["CG-8 a caller's read wakes no actor on a room mark still waiting to be written", cg8("room")],
  ["CG-8 hosting a type wakes no stored actor whose snapshot is still waiting to be written", cg8("stored")],
  ["CG-7 a lease renewal the store refuses late is renewed again, the lease not taken for lost", cg7],
  ["CG-6 a turn that reads another gate's waiting write waits on it, and runs again on what the store holds if it is refused", cg6],
  ["CG-9 a held write of one actor holds no send of another: its calls answer while that write waits (ticket 305)", cg9],
  ["CU memory, SQLite and Cluster alike: a turn the store keeps refusing: its caller hears Unavailable (StoreRefused, ran) at RefusedTurnWait, still tried, applied once the store recovers", cu, cuLimit()],
  ...(["effect", "actor"] as const).flatMap((who) => ([false, true] as const).map((late) =>
    [`CP memory, SQLite and Cluster alike: a turn refused ${late ? "late" : "at once"}, heard by ${who === "effect" ? "Effect code" : "an actor"}, runs again and its caller hears the saved run`, cp(who, late)] as const))
]
/** The bound of one check: a few hundred milliseconds needed, ten seconds given (CU's its own, `cuLimit`). */
const LIMIT_MS = 10_000
const only = process.argv[2]
if (only !== undefined) {
  // (a child: one check; CU's hang guard reported as such, not as CU failing)
  const [name, body, limit] = checks[Number(only)]!
  let hung: string | undefined
  const guarded = Effect.catchDefect(body, (d) => d instanceof HangGuard ? Effect.sync(() => { hung = d.message }) : Effect.die(d))
  await Effect.runPromise(check(name, guarded, `${limit ?? LIMIT_MS} millis`, () => hung))
  // (CU's guard, a check of its own: it passes when CU never went silent past it)
  if (name.startsWith("CU ")) console.log(hung === undefined ? `ok - output-gate hang guard: CU was never silent for ${HANG_GUARD_MS / 60_000} min` : `not ok - output-gate hang guard: ${hung}`)
  if (hung !== undefined) failed = true
  process.exit(failed ? 1 : 0)
}
// (the parent: each check in a process of its own, killed past its bound, so one that hangs, even spinning the event
// loop where no timeout can fire, fails alone and the next runs)
for (let i = 0; i < checks.length; i++) {
  // (SHEM_OG_ONLY: only the checks whose names start with it, test/output-gate-mutants.mjs's CU)
  if (process.env.SHEM_OG_ONLY !== undefined && !checks[i]![0].startsWith(process.env.SHEM_OG_ONLY)) continue
  const limit = checks[i]![2] ?? LIMIT_MS
  const out = await new Promise<{ readonly text: string; readonly killed: boolean }>((resolve) => {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), String(i)], { stdio: ["ignore", "pipe", "pipe"] })
    let text = "", killed = false
    child.stdout.on("data", (d) => { text += String(d) })
    child.stderr.on("data", (d) => { text += String(d) })
    const kill = setTimeout(() => { killed = true; child.kill("SIGKILL") }, limit + 2_000)
    // (on "close", once the child's output is all read: on "exit" its last lines could still be in the pipe)
    child.once("close", (code) => { clearTimeout(kill); if (code !== 0 && !killed && !text.includes("not ok")) text += `not ok - ${checks[i]![0]}\n  exited ${code}\n`; resolve({ text, killed }) })
  })
  if (out.killed) { failed = true; console.log(`not ok - ${checks[i]![0]}\n  did not end within ${limit / 1000} s (killed)`) }
  else { if (out.text.includes("not ok")) failed = true; process.stdout.write(out.text) }
}
process.exit(failed ? 1 : 0)
