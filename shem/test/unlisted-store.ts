/**
 * Ticket 6 (memory and SQLite): a `Store` that cannot list its ids (no `ids`) resumes its actors' pending work when
 * their type is hosted, as a store that can does. Before the fix such a store's actors re-sent their pending requests
 * only when each was next used (a call, a timer, another actor's message), so work a restart should resume waited.
 * The system now names each actor it stores in the store itself (`~actor/0`, `~actor/1`, ...: one entry per actor,
 * written once), and recovery restores the actors named there.
 * Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Logger, Schema } from "effect"
import { Actor, Call, Fn, Method, ShemProvider } from "../src/shem/index.js"
import type { StoreService } from "../src/shem/internal/launch.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), "60 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])
/** A store that cannot list its ids (as a key-value store without listing would be). */
const unlisted = () => {
  const m = new Map<string, string>()
  let clients: string | undefined
  const store: StoreService = { save: (k, v) => Effect.sync(() => { m.set(k, v) }), load: (k) => m.get(k), remove: (k) => Effect.sync(() => { m.delete(k) }), saveClients: (j) => Effect.sync(() => { clients = j }), loadClients: () => clients }
  return { m, store }
}

// An actor waiting on a function call when the process ends: the restart re-runs the call without any message to it.
let calls = 0
const Slow = Fn.define("ticket6slow", { argument: { x: Schema.Number }, result: Schema.Number })
const slow = Fn.implement(Slow)(({ x }) => Effect.as(Effect.andThen(Effect.sync(() => { calls++ }), Effect.sleep(150)), x))
const A = Actor.define("ticket6a", { make: { name: Schema.String }, methods: { go: {}, count: { result: Schema.Number } } })
const a = Actor.implement(A)({
  state: Schema.Number,
  methods: {
    go: Method.implement(A.methods.go)({ calls: { f: Call.one(Slow) }, on: { start: ({ request }) => [request.f({ x: 1 })], response: { f: ({ succeed }) => [succeed()] } } }),
    count: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }), ended: { go: ({ state }) => ({ state: state + 1 }) } }
})
const u1 = Effect.gen(function* () {
  calls = 0
  const { store } = unlisted()
  const env = () => ShemProvider.host(a).pipe(Layer.provide(slow), Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  // (three actors each start a call, then the provider goes before any answers)
  yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    for (const name of ["x", "y", "z"]) yield* Effect.provide(Actor.client(A)({ name }).go.trigger(), ctx)
    yield* Effect.sleep(40)
  }))
  assert.equal(calls, 3, "the control: each actor's call started")
  yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    yield* Effect.sleep(400)
    // (before any message reaches them)
    assert.equal(calls, 6, `after a restart, the pending function calls were not re-sent until each actor was used: ${calls} calls`)
    for (const name of ["x", "y", "z"]) assert.equal(yield* Effect.provide(Actor.client(A)({ name }).count(), ctx), 1, `${name}'s invocation was not served`)
  }))
})

// An actor waiting on another actor type hosted only after the restart: its request is re-sent when its type is hosted.
const B = Actor.define("ticket6b", { methods: { work: { result: Schema.Number }, seen: { result: Schema.Number } } })
const b = Actor.implement(B)({
  state: Schema.Number,
  methods: { work: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }), seen: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 0 }) }
})
const C = Actor.define("ticket6c", { methods: { go: {}, done: { result: Schema.Number } } })
const c = Actor.implement(C)({
  state: Schema.Number,
  methods: {
    go: Method.implement(C.methods.go)({ calls: { w: Call.one(B.methods.work) }, on: { start: ({ request }) => [request.w(undefined, Actor.idFor(B)())], response: { w: ({ succeed }) => [succeed()] } } }),
    done: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }), ended: { go: ({ state }) => ({ state: state + 1 }) } }
})
const u2 = Effect.gen(function* () {
  const { store } = unlisted()
  const boot = <A, E, R>(hosts: Layer.Layer<A, E, R>) => hosts.pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  // (B is not hosted in the first process: C's request waits for it, held in C's snapshot)
  yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(boot(ShemProvider.host(c)))
    yield* Effect.provide(Actor.client(C)().go.trigger(), ctx)
    yield* Effect.sleep(30)
  }))
  yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(boot(ShemProvider.host(b, c)))
    yield* Effect.sleep(200)
    // (B asked, not C: C has had no message since the restart)
    assert.equal(yield* Effect.provide(Actor.client(B)().seen(), ctx), 1, "after a restart, C's pending request to B was not re-sent until C was used")
    assert.equal(yield* Effect.provide(Actor.client(C)().done(), ctx), 1, "C's invocation was not served")
  }))
})

// The index costs one write per actor, not per turn: many turns of a few actors write a few entries, once each.
const u3 = Effect.gen(function* () {
  const { m, store } = unlisted()
  let indexWrites = 0
  const counted: StoreService = { ...store, save: (k, v) => Effect.suspend(() => { if (k.startsWith("~actor/")) indexWrites++; return store.save(k, v) }) }
  yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(ShemProvider.host(b).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, counted)), Layer.provide(quiet)))
    for (let i = 0; i < 50; i++) yield* Effect.provide(Actor.client(B)().work(), ctx)
  }))
  assert.equal(indexWrites, 1, `the index was written ${indexWrites} times for one actor`)
  assert.deepEqual([...m.keys()].filter((k) => k.startsWith("~actor/")), ["~actor/0"])
})

const main = Effect.gen(function* () {
  yield* check("T6-1 a store without ids: actors waiting on function calls re-send them when their type is hosted after a restart", u1)
  yield* check("T6-2 a store without ids: an actor's request to an actor type hosted after the restart is re-sent without a message to it", u2)
  yield* check("T6-3 a store without ids: its actor index is written once per actor", u3)
})
Effect.runPromise(main as Effect.Effect<void>).then(() => { if (failed) process.exit(1) })
