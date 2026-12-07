/**
 * Adversarial regressions, pass 36, on Effect Cluster (the Cluster checks of
 * code/shem/test/adversarial36.ts): each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { TestRunner } from "effect/cluster"
import * as ShemCluster from "../src/shem-cluster.js"
import { Actor, Child, Http, ShemProvider } from "shem"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "8 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const kind = (e: Exit.Exit<unknown, unknown>) => Exit.isSuccess(e) ? "succeeded" : Exit.hasInterrupts(e) ? "interrupted" : Exit.hasDies(e) ? "died" : "failed"

// ---------------------------------------------------------------- ADV36-1
const Thr1 = Actor.define("thr361", { make: { n: Schema.Number }, methods: { get: { result: Schema.Number } } })
const thr1 = Actor.implement(Thr1)({ state: Schema.Number, init: (): number => { throw new Error("no") }, methods: { get: ({ state, succeed }) => [succeed(state)] } })
const Maker1 = Actor.define("maker361", { methods: { make: { result: Schema.String } } })
const maker1 = Actor.implement(Maker1)({
  methods: {
    make: Child.invocation(Maker1.methods.make, {
      children: { c: Child.one(Actor.create(Thr1)) },
      on: {
        start: ({ call }) => [call("c", { n: 1 })],
        done: { c: ({ input, succeed }) => [succeed(input.ok ? input.result.key : "not created")] }
      }
    })
  }
})
const prog1 = Effect.gen(function* () {
  const m = yield* Actor.client(Maker1)()
  const key = yield* m.make()
  const id = { actor: "thr361", key } as Actor.Id<"thr361">
  const attached = kind(yield* Effect.exit(Effect.timeout(Effect.flatMap(Actor.attach(Thr1)(id), (a) => a.get()), "2 seconds")))
  const handle = yield* (Http.handler(Thr1) as unknown as Effect.Effect<Http.Handler>)
  const http = yield* Effect.promise(() => handle(new Request(`http://shem/thr361/${encodeURIComponent(key)}/get`, { method: "POST" })).then((r) => r.status))
  return { attached, http }
})
const adv361 = check("ADV36-1 Cluster: an actor-created actor that cannot start is answered interrupted when attached by its id (409), as on memory, not a die or a 404", Effect.gen(function* () {
  const onMemory = yield* (prog1.pipe(Effect.provide(ShemProvider.host(thr1, maker1).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<unknown>)
  const onCluster = yield* (prog1.pipe(Effect.provide(ShemProvider.host(thr1, maker1).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore)))) as Effect.Effect<unknown>)
  assert.deepEqual({ onCluster, onMemory }, { onCluster: { attached: "interrupted", http: 409 }, onMemory: { attached: "interrupted", http: 409 } })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv361
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
