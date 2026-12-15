/**
 * Adversarial regressions, pass 113: each check fails before its fix. Prints `ok - <name>` or `not ok - <name>` per
 * check; any failure exits non-zero. Public API only (decision 297): no casts, no `any`, no internal imports.
 */
import assert from "node:assert/strict"
import { Duration, Effect, Exit, Layer, Logger, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Invocation, ShemProvider, Timer, Call, Method } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit: Duration.Input = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), limit))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])
const silently = <A, E, R>(e: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error }
  console.log = () => {}; console.error = () => {}
  return Effect.ensuring(e, Effect.sync(() => { Object.assign(console, saved) }))
})

// ---------------------------------------------------------------- ADV113-1
// A submitted streaming invocation: its actor numbers each element it sends the durable client record and keeps them
// in its snapshot (`toClients`) until the record holding them is saved (pass 112). Once the record holds them, the
// entry's count (`base`) is all that is left; the actor's next snapshot left out an entry with no elements
// (`LocalSystem.save`, internal/local.ts), so after a restart the actor numbered its next element from 0 again, and the
// record dropped it as one it already had: the receipt never heard it (G1, "an emitted element"; G2, "each message is
// applied at least once"). The same count was lost when a turn was refused and the actor reloaded.
const W1 = Actor.define("adv113w1", { methods: { watch: { emits: Schema.Number }, poke: { result: Schema.Number } } })
const w1 = Actor.implement(W1)({
  state: Schema.Number, methods: {
    watch: Method.implement(W1.methods.watch)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ request, emit }) => [emit(1), request.t({ millis: 150 })], response: { t: ({ emit, succeed }) => [emit(2), succeed()] } }
    }),
    // (a turn that sends the record nothing: its snapshot is saved after the record holds the first element)
    poke: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] })
  },
  on: { start: () => ({ state: 0 }) }
})
const adv1 = (listed: boolean) => silently(Effect.gen(function* () {
  const m = new Map<string, string>()
  const st: { clients: string | undefined } = { clients: undefined }
  const base = { save: (k: string, v: string) => Effect.sync(() => { m.set(k, v) }), load: (k: string) => m.get(k), saveClients: (j: string) => Effect.sync(() => { st.clients = j }), loadClients: () => st.clients }
  const store: ShemProvider.Store["Service"] = listed ? { ...base, ids: () => [...m.keys()], remove: (k: string) => Effect.sync(() => { m.delete(k) }) } : base
  const env = () => ShemProvider.host(w1).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  const receipt = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const c = Actor.client(W1)()
    const r = yield* Effect.provide(c.watch.submit(), ctx)
    yield* Effect.sleep(20)
    yield* Effect.provide(c.poke(), ctx)
    // (the provider goes before the sleep ends: a restart)
    return r
  }))
  const elements = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const c = Actor.client(W1)()
    yield* Effect.provide(c.poke(), ctx)   // (a store that cannot list its ids: its actor resumes on first use)
    return yield* Effect.provide(Effect.timeout(Effect.flatMap(Invocation.attach(W1)(receipt), (call) => Ch.runCollect(call)), "3 seconds"), ctx)
  }))
  assert.deepEqual(elements, [1, 2], "the receipt's elements")
}))

// The same count lost without a restart: a turn the store refuses drops what the actor numbered, and the actor,
// reloaded from its snapshot, which had left the count out, numbered the element of the retried turn 0 again.
const adv1b = (listed: boolean) => silently(Effect.gen(function* () {
  const m = new Map<string, string>()
  const st: { clients: string | undefined; refuseNext: boolean; refused: number } = { clients: undefined, refuseNext: false, refused: 0 }
  const base = {
    save: (k: string, v: string) => Effect.sync(() => { if (st.refuseNext && k.startsWith("adv113w1/")) { st.refuseNext = false; st.refused++; throw new Error("the store is busy") } m.set(k, v) }),
    load: (k: string) => m.get(k), saveClients: (j: string) => Effect.sync(() => { st.clients = j }), loadClients: () => st.clients
  }
  const store: ShemProvider.Store["Service"] = listed ? { ...base, ids: () => [...m.keys()], remove: (k: string) => Effect.sync(() => { m.delete(k) }) } : base
  const env = () => ShemProvider.host(w1).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  const elements = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const c = Actor.client(W1)()
    const r = yield* Effect.provide(c.watch.submit(), ctx)
    yield* Effect.sleep(20)
    yield* Effect.provide(c.poke(), ctx)
    // (the store refuses the next turn of the actor: the sleep's end, which sends the second element)
    st.refuseNext = true
    return yield* Effect.provide(Effect.timeout(Effect.flatMap(Invocation.attach(W1)(r), (call) => Ch.runCollect(call)), "3 seconds"), ctx)
  }))
  assert.equal(st.refused, 1, "the control: the store refused the turn sending the second element")
  assert.deepEqual(elements, [1, 2], "the receipt's elements")
}))

// ---------------------------------------------------------------- ADV113-2
// The same loss for the elements an actor sends its request (`send`, pass 111): the caller numbers them and keeps them
// in its snapshot (`sent`) until the callee's snapshot holds them; the callee's save then leaves only the count
// (`base`). The caller's next snapshot left out an entry with no elements (`LocalSystem.save`, internal/local.ts), so
// after a restart, or a refused turn, its next element was numbered 0 again and the callee dropped it as one it had
// had: here the sum came out 5, not 7 (G1, "an emitted element"; G2, "none is lost").
const K2 = Actor.define("adv113k2", { methods: { sum: { receives: Schema.Number, result: Schema.Number } } })
const k2 = Actor.implement(K2)({
  methods: {
    sum: Method.implement(K2.methods.sum)({
      state: Schema.Number, on: { start: () => ({ state: 0 }), received: ({ state, element, succeed }) => element === 0 ? [succeed(state)] : { state: state + element } }
    })
  }
})
const P2 = Actor.define("adv113p2", { methods: { go: { result: Schema.Number }, poke: { result: Schema.Number }, result: { result: Schema.Number } } })
const p2 = Actor.implement(P2)({
  state: Schema.Number, methods: {
    go: Method.implement(P2.methods.go)({
      calls: { s: Call.one(K2.methods.sum), t: Call.one(Timer.Sleep), u: Call.one(Timer.Sleep) },
      on: {
        start: ({ request }) => [request.s(undefined, Actor.idFor(K2)()), request.t({ millis: 40 })],
        response: {
          t: ({ calls, send, request }) => [...(calls.s ? [send(calls.s, 5)] : []), request.u({ millis: 300 })],
          u: ({ calls, send }) => calls.s ? [send(calls.s, 2), send(calls.s, 0)] : [],
          s: ({ response, succeed }) => Exit.isSuccess(response) ? [succeed(response.value)] : []
        }
      }
    }),
    // (a turn that sends the request nothing: its snapshot is saved after the callee holds the first element)
    poke: ({ state, succeed }) => [succeed(state)],
    result: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: -1 }), ended: { go: ({ outcome }) => ({ state: Exit.isSuccess(outcome) ? outcome.value : 0 }) } }
})

const adv2 = (listed: boolean, how: "restart" | "refused turn") => silently(Effect.gen(function* () {
  const m = new Map<string, string>()
  const st = { refuseNext: false, refused: 0 }
  const base = {
    save: (k: string, v: string) => Effect.sync(() => { if (st.refuseNext && k.startsWith("adv113p2/")) { st.refuseNext = false; st.refused++; throw new Error("the store is busy") } m.set(k, v) }),
    load: (k: string) => m.get(k), saveClients: (_: string) => Effect.void, loadClients: () => undefined
  }
  const store: ShemProvider.Store["Service"] = listed ? { ...base, ids: () => [...m.keys()], remove: (k: string) => Effect.sync(() => { m.delete(k) }) } : base
  const env = () => ShemProvider.host(p2, k2).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  const first = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const c = Actor.client(P2)()
    yield* Effect.provide(c.go.trigger(), ctx)
    yield* Effect.sleep(150)
    yield* Effect.provide(c.poke(), ctx)
    if (how === "restart") return -2   // (the provider goes before the second sleep ends: a restart)
    // (the store refuses the next turn of the caller: the second sleep's end, which sends 2 and 0)
    st.refuseNext = true
    yield* Effect.sleep(800)
    return yield* Effect.provide(c.result(), ctx)
  }))
  const result = how === "refused turn" ? first : yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const c = Actor.client(P2)()
    yield* Effect.provide(c.poke(), ctx)   // (a store that cannot list its ids: its actor resumes on first use)
    yield* Effect.sleep(800)
    return yield* Effect.provide(c.result(), ctx)
  }))
  if (how === "refused turn") assert.equal(st.refused, 1, "the control: the store refused the turn sending 2 and 0")
  assert.equal(result, 7, "the callee's sum of the elements its caller sent")
}))

await Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV113-1 a submitted stream's element sent after a restart, once its record held the earlier ones, reaches its receipt (store listing its ids)", adv1(true))
  yield* check("ADV113-1 a submitted stream's element sent after a restart, once its record held the earlier ones, reaches its receipt (store not listing its ids)", adv1(false))
  yield* check("ADV113-1 a submitted stream's element from a turn the store refused once, after its record held the earlier ones, reaches its receipt (store listing its ids)", adv1b(true))
  yield* check("ADV113-1 a submitted stream's element from a turn the store refused once, after its record held the earlier ones, reaches its receipt (store not listing its ids)", adv1b(false))
  for (const how of ["restart", "refused turn"] as const) for (const listed of [true, false])
    yield* check(`ADV113-2 an element an actor sends its request after a ${how}, once the callee held the earlier ones, reaches the callee (store ${listed ? "" : "not "}listing its ids)`, adv2(listed, how))
}))
if (failed) process.exit(1)
