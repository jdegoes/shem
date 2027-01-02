/**
 * Adversarial regressions, pass 110: each check fails before its fix. Prints `ok - <name>` or `not ok - <name>` per
 * check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Deferred, Effect, Exit, Layer, Logger, Schema } from "effect"
import { Actor, Fn, ShemProvider, Timer, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])
const silently = <A, E, R>(e: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error }
  console.log = () => {}; console.error = () => {}
  return Effect.ensuring(e, Effect.sync(() => { Object.assign(console, saved) }))
})

// ---------------------------------------------------------------- ADV110-1
// A turn that sets two timers, with a store that cannot list its ids (its timers kept all in one entry, `~timers`),
// stored only the last: LocalSystem.schedule (internal/local.ts) wrote the entry as the timers armed so far plus the
// new one, but a turn's timers are armed only once its snapshot is saved, so each write of the turn left out the ones
// before it. A restart then armed only the last timer, and the invocation waiting on the others waited for ever.
// Judged by order, not by time (ticket 631): the first provider goes once the turn's timers are written (a write of
// `~timers` holding both), or once one of them is gone from it (the turn's writes are over, and it kept fewer). The
// restart is asked for its count once the actor's snapshot says the invocation was served (its state 1), or once both
// timers have fired there (`~timers` written empty) and the actor's next snapshot is saved (it was not served). Before,
// the provider went 30 ms after the trigger: on a loaded machine, a stop of the process longer than the timers' 150 ms
// let both fire, and leave the entry, before it went (the writes 1, 2, 1, 0, then the close), so it kept none.
// A timer fired before the provider went (a stop longer than `SLEEP1`) leaves the restart nothing to arm: no verdict.
/** How long the turn's two timers sleep (ms): longer than the provider takes to go once they are written. */
const SLEEP1 = 1000
const A1 = Actor.define("adv110a1", { methods: { go: {}, count: { result: Schema.Number } } })
const a1 = (Actor.implement(A1) as any)({
  state: Schema.Number,
  methods: {
    go: (Method.implement as any)(A1.methods.go)({
      state: Schema.Number,
      calls: { x: Call.one(Timer.Sleep), y: Call.one(Timer.Sleep) },
      on: {
        start: ({ request }: any) => ({ state: 0, do: [request.x({ millis: SLEEP1 }), request.y({ millis: SLEEP1 })] }),
        response: { x: ({ state, succeed }: any) => state === 1 ? [succeed()] : { state: 1 }, y: ({ state, succeed }: any) => state === 1 ? [succeed()] : { state: 1 } }
      }
    }),
    count: ({ state, succeed }: any) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }), ended: { go: ({ state }: any) => ({ state: state + 1 }) } }
})
/** A store that cannot list its ids; `saved(k, v)` is told each write, in order. */
const unlisted = (saved: (k: string, v: string) => void = () => {}) => {
  const m = new Map<string, string>()
  return { m, store: { save: (k: string, v: string) => Effect.sync(() => { m.set(k, v); saved(k, v) }), load: (k: string) => m.get(k), saveClients: () => Effect.void, loadClients: () => undefined } }
}
const adv1 = silently(Effect.gen(function* () {
  // (the writes of `~timers`, in order, across both providers, and the two points the check waits for)
  const writes: Array<number> = []
  const written = yield* Deferred.make<void>()
  const settled = yield* Deferred.make<void>()
  let restarted = false, emptied = false
  const { m, store } = unlisted((k, v) => {
    if (k === "~timers") {
      const n = (JSON.parse(v || "[]") as Array<unknown>).length
      writes.push(n)
      if (!restarted && (n === 2 || n < Math.max(...writes))) Deferred.doneUnsafe(written, Effect.void)
      if (restarted && n === 0) emptied = true
    } else if (restarted && k === "adv110a1/arg:") {
      const served = (JSON.parse(v) as { readonly node?: { readonly state?: number } }).node?.state === 1
      if (served || emptied) Deferred.doneUnsafe(settled, Effect.void)
    }
  })
  const env = () => (ShemProvider.host as any)(a1).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet)) as Layer.Layer<ShemProvider.ShemProvider>
  // (the turn that sets both timers, then the provider goes, once they are written and before they are due)
  yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    yield* Effect.provide(Actor.client(A1)().go.trigger(), ctx)
    yield* Deferred.await(written)
  }))
  const firstWrites = [...writes]
  const both = firstWrites.indexOf(2)
  assert.ok(both >= 0, `the store kept ${Math.max(0, ...firstWrites)} of the turn's 2 timers (its writes of them: ${firstWrites.join(", ")})`)
  assert.ok(firstWrites.slice(both + 1).every((n) => n === 2), `NO VERDICT: a timer fired before the provider went (its writes of them: ${firstWrites.join(", ")}): the process stopped longer than ${SLEEP1} ms`)
  // (a restart arms what the store holds: both timers end, and the invocation is served)
  restarted = true
  const count = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    yield* Deferred.await(settled)
    return yield* Effect.provide(Actor.client(A1)().count(), ctx)
  }))
  assert.equal(count, 1, "after a restart, the invocation waiting on the turn's two timers was never served")
}))

// ---------------------------------------------------------------- ADV110-2
// A store that cannot list its ids refusing the rewrite of its one `~timers` entry after a timer left memory (a sleep
// interrupted, here; likewise a fired timer applied, or a triggered request applied, in `~triggered`) kept the entry
// for good: LocalSystem (internal/local.ts, the transport's `cancel` and the drain's removal) only logged the refusal,
// where a per-key removal (`drop`) is retried. A restart then armed the timer again. Found by faults.ts's new store
// shape (pass 110).
const F2 = Fn.define("adv110f2", { argument: { x: Schema.Number }, result: Schema.Number })
const A2 = Actor.define("adv110a2", { methods: { go: { result: Schema.String } } })
const a2 = (Actor.implement(A2) as any)({
  methods: {
    go: (Method.implement as any)(A2.methods.go)({
      calls: { l: Call.one(Timer.Sleep), f: Call.one(F2) },
      on: {
        start: ({ request }: any) => [request.l({ millis: 1e9 }), request.f({ x: 1 })],
        response: { l: () => [], f: ({ calls, interrupt, succeed }: any) => [...(calls.l ? [interrupt(calls.l)] : []), succeed("done")] }
      }
    })
  }
})
const f2 = (Fn.implement(F2) as any)(({ x }: { x: number }) => Effect.as(Effect.sleep(20), x))
const adv2 = silently(Effect.gen(function* () {
  const m = new Map<string, string>()
  // (the first rewrite of `~timers` that drops a timer is refused, once)
  const state = { armed: true, refused: 0 }
  const store = {
    save: (k: string, v: string) => Effect.sync(() => {
      if (state.armed && k === "~timers" && (JSON.parse(v) as Array<unknown>).length < (JSON.parse(m.get(k) ?? "[]") as Array<unknown>).length) { state.armed = false; state.refused++; throw new Error("the store is busy") }
      m.set(k, v)
    }),
    load: (k: string) => m.get(k), saveClients: () => Effect.void, loadClients: () => undefined
  }
  const got = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build((ShemProvider.host as any)(a2).pipe(Layer.provide(f2), Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet)) as Layer.Layer<ShemProvider.ShemProvider>)
    const answer = yield* Effect.provide(Actor.client(A2)().go(), ctx)
    yield* Effect.sleep(400)
    return answer
  }))
  assert.equal(got, "done")
  assert.equal(state.refused, 1, "the control: the store refused the rewrite that drops the interrupted sleep's timer")
  assert.deepEqual(JSON.parse(m.get("~timers") ?? "[]"), [], `the interrupted sleep's timer stayed in the store: ${m.get("~timers")}`)
}))

// ---------------------------------------------------------------- ADV110-3
// A store that cannot list its ids: a function call running when the process ended was never re-sent, and its
// invocation waited for ever. Recovery (`LocalSystem.resume`, internal/local.ts) finds the actors to restore through
// the store's `ids`; with none it restored nothing, and an actor restored later, on first use, did not re-send its
// pending requests. Now an actor's pending requests are re-sent as it is first restored in a process. Found by
// faults.ts's new store shape (pass 110).
const F3 = Fn.define("adv110f3", { argument: { x: Schema.Number }, result: Schema.Number })
const A3 = Actor.define("adv110a3", { methods: { go: {}, count: { result: Schema.Number } } })
const a3 = (Actor.implement(A3) as any)({
  state: Schema.Number,
  methods: {
    go: (Method.implement as any)(A3.methods.go)({ calls: { f: Call.one(F3) }, on: { start: ({ request }: any) => [request.f({ x: 1 })], response: { f: ({ succeed }: any) => [succeed()] } } }),
    count: ({ state, succeed }: any) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }), ended: { go: ({ state }: any) => ({ state: state + 1 }) } }
})
const f3 = (Fn.implement(F3) as any)(({ x }: { x: number }) => Effect.as(Effect.sleep(100), x))
const adv3 = silently(Effect.gen(function* () {
  const { store } = unlisted()
  const env = () => (ShemProvider.host as any)(a3).pipe(Layer.provide(f3), Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet)) as Layer.Layer<ShemProvider.ShemProvider>
  // (the function call starts, then the provider goes before it answers)
  yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    yield* Effect.provide(Actor.client(A3)().go.trigger(), ctx)
    yield* Effect.sleep(30)
  }))
  const count = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const c = (Actor.client(A3)()) as any
    yield* Effect.provide(c.count(), ctx)
    yield* Effect.sleep(400)
    return yield* Effect.provide(c.count(), ctx)
  }))
  assert.equal(count, 1, "after a restart, the invocation whose function call was running was never served")
}))

// ---------------------------------------------------------------- ADV110-4
// An interruption of a request to an actor, made by a turn whose snapshot was saved just before the process ended,
// was lost: the caller's snapshot no longer holds the request, so no recovery sends the interruption again, and the
// callee served the request for ever (its timer kept in the store). LocalSystem's transport (internal/local.ts,
// `send`) kept only triggered requests in the store before a turn's snapshot; an interruption is kept now, as they
// are, until the callee applies it. Found by faults.ts (SQLite, a restart between save and send, a `cut` step).
const B4 = Actor.define("adv110b4", { methods: { hang: {}, open: { result: Schema.Number } } })
const b4 = (Actor.implement(B4) as any)({
  methods: {
    hang: (Method.implement as any)(B4.methods.hang)({ calls: { z: Call.one(Timer.Sleep) }, on: { start: ({ request }: any) => [request.z({ millis: 1e9 })], response: { z: ({ succeed }: any) => [succeed()] } } }),
    open: ({ serving, succeed }: any) => [succeed(Object.keys(serving.hang).length)]
  }
})
const A4 = Actor.define("adv110a4", { methods: { go: {}, cut: {} } })
const a4 = (Actor.implement(A4) as any)({
  methods: {
    go: (Method.implement as any)(A4.methods.go)({ calls: { h: Call.one(B4.methods.hang) }, on: { start: ({ request }: any) => [request.h(undefined, Actor.idFor(B4)())], response: { h: ({ succeed }: any) => [succeed()] } } }),
    cut: ({ serving, interrupt, succeed }: any) => [...Object.values(serving.go).map((h) => interrupt(h)), succeed()]
  }
})
const adv4 = silently(Effect.gen(function* () {
  const m = new Map<string, string>()
  // (the process dies just after A's snapshot of `cut` lands: every later write is lost)
  const state = { dieAfterA: false, dead: false }
  const store = {
    save: (k: string, v: string) => Effect.sync(() => { if (state.dead) return; m.set(k, v); if (state.dieAfterA && k.startsWith("adv110a4/")) state.dead = true }),
    load: (k: string) => m.get(k), ids: () => [...m.keys()], remove: (k: string) => Effect.sync(() => { if (!state.dead) m.delete(k) }),
    saveClients: () => Effect.void, loadClients: () => undefined
  }
  const env = () => (ShemProvider.host as any)(a4, b4).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet)) as Layer.Layer<ShemProvider.ShemProvider>
  yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const a = (Actor.client(A4)()) as any
    yield* Effect.provide(a.go.trigger(), ctx)
    yield* Effect.sleep(50)
    const b = (Actor.client(B4)()) as any
    assert.equal(yield* Effect.provide(b.open(), ctx), 1, "the control: B serves the request")
    state.dieAfterA = true
    yield* Effect.exit(Effect.timeout(Effect.provide(a.cut(), ctx), "1 second"))
  }))
  assert.ok(state.dead, "the control: the process never died after A saved its cut")
  state.dead = false; state.dieAfterA = false
  const open = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    yield* Effect.sleep(300)
    const b = (Actor.client(B4)()) as any
    return yield* Effect.provide(b.open(), ctx)
  }))
  assert.equal(open, 0, "after a restart, B still serves the request its caller interrupted just before the process ended")
  assert.deepEqual([...m.keys()].filter((k) => k.startsWith("~timer/")), [], "the interrupted request's timer stayed in the store")
}))

// ---------------------------------------------------------------- ADV110-5
// A store that cannot list its ids kept a triggered request (and, since ADV110-4, an interruption) in its one
// `~triggered` entry without the turn that made it, so a process ending after that write and before the turn's snapshot
// left a request of a turn never saved: the restart sent it, and the turn, run again from its re-sent input, sent it
// again (a per-key entry names its sender and turn, and a restart drops one whose turn was never saved, decision 291).
// Now the one entry names them too.
const B5 = Actor.define("adv110b5", { methods: { note: { argument: { s: Schema.String } }, log: { result: Schema.Array(Schema.String) } } })
const b5 = Actor.implement(B5)({
  state: Schema.Array(Schema.String), methods: { note: ({ state, argument }) => ({ state: [...state, argument.s] }), log: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: [] }) }
})
const A5 = Actor.define("adv110a5", { methods: { go: { result: Schema.String } } })
const a5 = (Actor.implement(A5) as any)({ calls: { note: Call.one(B5.methods.note) }, methods: { go: ({ trigger, succeed }: any) => [trigger.note({ s: "once" }, Actor.idFor(B5)()), succeed("sent")] } })
const adv5 = silently(Effect.gen(function* () {
  const m = new Map<string, string>()
  let clients: string | undefined
  // (the process dies just after the turn's `~triggered` write: its snapshot, and every later write, is lost)
  const state = { dead: false, armed: true }
  const store = {
    save: (k: string, v: string) => Effect.sync(() => { if (state.dead) return; m.set(k, v); if (state.armed && k === "~triggered" && v !== "[]") { state.armed = false; state.dead = true } }),
    load: (k: string) => m.get(k), saveClients: (j: string) => Effect.sync(() => { if (!state.dead) clients = j }), loadClients: () => clients
  }
  const env = () => (ShemProvider.host as any)(a5, b5).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet)) as Layer.Layer<ShemProvider.ShemProvider>
  yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    yield* Effect.provide(Actor.client(A5)().go.submit(), ctx)
    yield* Effect.sleep(50)
  }))
  assert.ok(state.dead, "the control: the process died at the turn's ~triggered write")
  state.dead = false
  const log = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    yield* Effect.sleep(200)
    return yield* Effect.provide(Actor.client(B5)().log(), ctx)
  }))
  assert.deepEqual(log, ["once"], "after a restart, the triggered request of a turn never saved was applied as well as the re-run turn's")
}))

// ---------------------------------------------------------------- ADV110-6
// A trigger whose turn the store refused was lost: the memory and SQLite providers' `trigger` (internal/launch.ts)
// opened it as a call with a client handle that nobody heard, so a refused turn answered that handle "interrupted"
// (as a call's caller hears it) and nothing sent the trigger again, where a wire no caller waits on is held and
// retried (decision 291). Found by faults.ts (Http over SQLite: a function's trigger through `Http.provider`, sent
// to the server's `trigger` by `Prefer: respond-async`, its turn refused); the same holds of a trigger made locally.
const B6 = Actor.define("adv110b6", { methods: { note: { argument: { s: Schema.String } }, log: { result: Schema.Array(Schema.String) } } })
const b6 = Actor.implement(B6)({
  state: Schema.Array(Schema.String), methods: { note: ({ state, argument }) => ({ state: [...state, argument.s] }), log: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: [] }) }
})
const adv6 = silently(Effect.gen(function* () {
  const m = new Map<string, string>()
  const state = { armed: false, refused: 0 }
  const store = {
    save: (k: string, v: string) => Effect.sync(() => { if (state.armed && k.startsWith("adv110b6/")) { state.armed = false; state.refused++; throw new Error("the store is full") } m.set(k, v) }),
    load: (k: string) => m.get(k), ids: () => [...m.keys()], remove: (k: string) => Effect.sync(() => { m.delete(k) }), saveClients: () => Effect.void, loadClients: () => undefined
  }
  const log = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build((ShemProvider.host as any)(b6).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet)) as Layer.Layer<ShemProvider.ShemProvider>)
    const c = (Actor.client(B6)()) as any
    yield* Effect.provide(c.log(), ctx)
    state.armed = true
    yield* Effect.provide(c.note.trigger({ s: "triggered" }), ctx)
    yield* Effect.sleep(400)
    return yield* Effect.provide(c.log(), ctx)
  }))
  assert.equal(state.refused, 1, "the control: the store refused the trigger's turn")
  assert.deepEqual(log, ["triggered"], "a trigger whose turn the store refused was never applied")
}))

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV110-1 a turn's two timers are both stored and both fire after a restart (a store that cannot list its ids)", adv1 as never)
  yield* check("ADV110-2 a refused rewrite of the one timers entry after a sleep is interrupted is retried: no stale timer stays (a store that cannot list its ids)", adv2 as never)
  yield* check("ADV110-3 a function call running when the process ended is re-sent once its actor is restored (a store that cannot list its ids)", adv3 as never)
  yield* check("ADV110-4 an interruption whose caller's snapshot was saved just before the process ended reaches its callee after the restart", adv4 as never)
  yield* check("ADV110-5 a triggered request of a turn never saved is not sent after a restart (a store that cannot list its ids)", adv5 as never)
  yield* check("ADV110-6 a trigger whose turn the store refused is retried, not lost (memory-durable)", adv6 as never)
})).then(() => process.exit(failed ? 1 : 0))
