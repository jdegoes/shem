/**
 * Adversarial regressions, pass 35, on Effect Cluster (the Cluster checks of
 * code/shem/test/adversarial35.ts): each check is a bug an adversarial read
 * found (it failed before its fix; decision 217). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { TestRunner } from "effect/cluster"
import * as ShemCluster from "../src/shem-cluster.js"
import { Actor, Http, ShemProvider, TestRuntime } from "shem"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "5 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const kind = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? "succeeded" : Exit.hasInterrupts(e) ? "interrupted" : Exit.hasDies(e) ? "died" : "failed"

// ---------------------------------------------------------------- ADV35-1
// A created actor that cannot start (its `on.start` throws; decision 212: "the actor does not start, and its callers
// hear interruption, on every provider"). Memory's `Actor.create` returns its id (launch.ts `start` ->
// `sys.create`, which keeps the init in `pendingInit`), and a call through that client is interrupted. But the
// same id given back to `Actor.fromId` (or to `Http.handler`, or `Invocation.attach`) goes through
// `provider.start(.., { id })`, whose pass-34 fix lets only argument ids through: `!sys.ensure(id) &&
// !id.key.startsWith("arg:")` throws "no actor", so the client from the id dies and `Http.handler` answers 404 "no such
// actor". On Cluster the id is one this runner created (`createdHere`), so that client works, its call is
// interrupted, and `Http.handler` answers 409, as it does for an actor for an argument that cannot start.
const Thr1 = Actor.define("thr351", { make: { n: Schema.Number }, methods: { get: { result: Schema.Number } } })
const thr1 = Actor.implement(Thr1)({ state: Schema.Number, methods: { get: ({ succeed }) => [succeed(1)] },
  on: { start: () => ({ state: ((): number => { throw new Error("no") })() }) } })
const prog1 = Effect.gen(function* () {
  const c = yield* Actor.create(Thr1)({ n: 1 })
  const direct = kind(yield* Effect.exit(Effect.timeout(c.get(), "2 seconds")))
  const id = Actor.idOf(c)
  const fromId = kind(yield* Effect.exit(Effect.timeout(Actor.fromId(Thr1)(id).get(), "2 seconds")))
  const handle = yield* (Http.handler(Thr1) as unknown as Effect.Effect<Http.Handler>)
  const http = yield* Effect.promise(() => handle(new Request(`http://shem/thr351/${encodeURIComponent(id.key)}/get`, { method: "POST" })).then((r) => r.status))
  return { direct, fromId, http }
})
const adv351 = check("ADV35-1 memory: a created actor that cannot start is answered interrupted when reached by `Actor.fromId` on its id (409 over Http.handler), as its own client's call is and as on Cluster, not a die or a 404", Effect.gen(function* () {
  const onMemory = yield* (prog1.pipe(Effect.provide(ShemProvider.host(thr1).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<unknown>)
  const onCluster = yield* (prog1.pipe(Effect.provide(ShemProvider.host(thr1).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore)))) as Effect.Effect<unknown>)
  assert.deepEqual({ onCluster, onMemory }, { onCluster: { direct: "interrupted", fromId: "interrupted", http: 409 }, onMemory: { direct: "interrupted", fromId: "interrupted", http: 409 } })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv351
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
