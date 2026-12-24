/**
 * Adversarial regressions, pass 112: each check fails before its fix. Prints `ok - <name>` or `not ok - <name>` per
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

// ---------------------------------------------------------------- ADV112-1
// A submitted invocation's outcome reaches its client record, which is saved for receipts; a store refusing that save
// was only logged (`LocalSystem.deliver`, case "client", internal/local.ts). The record had already dropped its invoke
// (once its actor had it), and the callee no longer holds the invocation, so nothing held the outcome but memory: a
// restart before the next record save lost it, and a receipt attached after the restart waited for ever although its
// callee had ended (G1: "what Shem has acknowledged survives a crash, restart ...", a submission's receipt among it;
// G5: a call "does not hang once the callee has ended"). The actor now keeps the end it sent (in its snapshot) until the
// record holding it is saved, and sends it again when restored; a refused record save is also retried.
const T1 = Actor.define("adv112t1", { methods: { add: { argument: { by: Schema.Number }, result: Schema.Number }, total: { result: Schema.Number } } })
const t1 = Actor.implement(T1)({
  state: Schema.Number, methods: {
    add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }),
    total: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }) }
})
const adv1 = (listed: boolean) => silently(Effect.gen(function* () {
  const m = new Map<string, string>()
  const st: { refuseOutcome: boolean; refused: number; clients: string | undefined } = { refuseOutcome: false, refused: 0, clients: undefined }
  const base = {
    // (the store refuses the first record save that holds an outcome: one entry per record, ticket 32)
    save: (k: string, v: string) => Effect.sync(() => { if (k.startsWith("~receipt") && st.refuseOutcome && v.includes("\"outcome\"")) { st.refuseOutcome = false; st.refused++; throw new Error("the store is busy") } m.set(k, v) }), load: (k: string) => m.get(k),
    saveClients: (j: string) => Effect.sync(() => { st.clients = j }),
    loadClients: () => st.clients
  }
  const store: ShemProvider.Store["Service"] = listed ? { ...base, ids: () => [...m.keys()], remove: (k: string) => Effect.sync(() => { m.delete(k) }) } : base
  const env = () => ShemProvider.host(t1).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  const receipt = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const c = Actor.client(T1)()
    st.refuseOutcome = true
    const r = yield* Effect.provide(c.add.submit({ by: 5 }), ctx)
    yield* Effect.sleep(20)
    // (the provider goes before any other record is saved: a restart)
    return r
  }))
  assert.equal(st.refused, 1, "the control: the store refused the record save holding the outcome")
  const outcome = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const c = Actor.client(T1)()
    yield* Effect.provide(c.total(), ctx)   // (a store that cannot list its ids: its actor resumes on first use)
    return yield* Effect.provide(Effect.timeout(Effect.flatMap(Invocation.attach(T1)(receipt), (call) => call), "2 seconds"), ctx)
  }))
  assert.equal(outcome, 5, "the receipt's outcome")
}))

// ---------------------------------------------------------------- ADV112-2
// As ADV112-1, for an element: a submitted streaming invocation's element reached its client record, whose save the
// store refused (only logged); the callee's snapshot no longer held the element, so a restart before the next record
// save lost it, and the receipt attached after the restart heard the rest without it (G1, "an emitted element"). The
// elements an actor sends a submitted invocation are now numbered and kept by it until the record holding them is
// saved, as those it sends an actor caller are (pass 107); the restart's re-sent invoke replays them, and the record
// drops the ones it has.
const W2 = Actor.define("adv112w2", { methods: { watch: { emits: Schema.Number }, total: { result: Schema.Number } } })
const w2 = Actor.implement(W2)({
  state: Schema.Number, methods: {
    watch: Method.implement(W2.methods.watch)({
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ request, emit }) => [emit(1), request.t({ millis: 80 })], response: { t: ({ emit, succeed }) => [emit(2), succeed()] } }
    }),
    total: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }) }
})
const adv2 = (listed: boolean) => silently(Effect.gen(function* () {
  const m = new Map<string, string>()
  const st: { refuseFirst: boolean; refused: number; clients: string | undefined } = { refuseFirst: false, refused: 0, clients: undefined }
  const base = {
    // (the store refuses the first record save that holds the first element: one entry per record, ticket 32)
    save: (k: string, v: string) => Effect.sync(() => { if (k.startsWith("~receipt") && st.refuseFirst && v.includes("\"elements\":[1]")) { st.refuseFirst = false; st.refused++; throw new Error("the store is busy") } m.set(k, v) }), load: (k: string) => m.get(k),
    saveClients: (j: string) => Effect.sync(() => { st.clients = j }),
    loadClients: () => st.clients
  }
  const store: ShemProvider.Store["Service"] = listed ? { ...base, ids: () => [...m.keys()], remove: (k: string) => Effect.sync(() => { m.delete(k) }) } : base
  const env = () => ShemProvider.host(w2).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(Layer.succeed(ShemProvider.Store, store)), Layer.provide(quiet))
  const receipt = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const c = Actor.client(W2)()
    st.refuseFirst = true
    const r = yield* Effect.provide(c.watch.submit(), ctx)
    yield* Effect.sleep(20)
    return r
  }))
  assert.equal(st.refused, 1, "the control: the store refused the record save holding the first element")
  const elements = yield* Effect.scoped(Effect.gen(function* () {
    const ctx = yield* Layer.build(env())
    const c = Actor.client(W2)()
    yield* Effect.provide(c.total(), ctx)
    return yield* Effect.provide(Effect.timeout(Effect.flatMap(Invocation.attach(W2)(receipt), (call) => Ch.runCollect(call)), "3 seconds"), ctx)
  }))
  assert.deepEqual(elements, [1, 2], "the receipt's elements")
}))

await Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV112-1 a submitted invocation whose outcome's record save the store refused still answers its receipt after a restart (store listing its ids)", adv1(true))
  yield* check("ADV112-1 a submitted invocation whose outcome's record save the store refused still answers its receipt after a restart (store not listing its ids)", adv1(false))
  yield* check("ADV112-2 a submitted invocation's element whose record save the store refused reaches its receipt after a restart (store listing its ids)", adv2(true))
  yield* check("ADV112-2 a submitted invocation's element whose record save the store refused reaches its receipt after a restart (store not listing its ids)", adv2(false))
}))
if (failed) process.exit(1)
