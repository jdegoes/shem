/**
 * Adversarial regressions, pass 53, on Effect Cluster (the Cluster checks of
 * code/shem/test/adversarial53.ts): each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import { TestRunner } from "effect/cluster"
import { Actor, ShemProvider, TestRuntime, Timer, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV53-1
// Decision 234's Effect Cluster fix is incomplete: ClusterProvider.ts `onTime` chains a timer after the place's
// `lastTimer` only when that one is due no later (`last.at <= at`), and `lastTimer` keeps only the latest-due
// timer. Once a timer due later than the rest is pending at a place (here "c", a 300 ms sleep started
// first), two timers due at one time set after it ("a", then "b") each find `last` = "c" (due later), so neither
// waits on anything: each forks its own sleep and `Fire` straight to the entity, and they race as before the fix
// (a few in 200 end "b" first). TestRuntime and memory end "a" first every time.
const Trio = Actor.define("adv53trio", { methods: { order: { result: Schema.String } } })
const trio = Actor.implement(Trio)({
  methods: {
    order: Method.implement(Trio.methods.order)({
      calls: { a: Call.one(Timer.Sleep), b: Call.one(Timer.Sleep), c: Call.one(Timer.Sleep) },
      on: {
        // "c" (due later) first, then "a" and "b", due at one time: "a" ends first, the invocation succeeds "a"
        start: ({ request }: any) => [request.c({ millis: 300 }), request.a({ millis: 30 }), request.b({ millis: 30 })],
        response: { a: ({ succeed }: any) => [succeed("a")], b: ({ succeed }: any) => [succeed("b")], c: ({ succeed }: any) => [succeed("c")] }
      }
    } as never)
  }
} as never)
const orders = (n: number) => Effect.gen(function* () {
  const seen: Record<string, number> = {}
  for (let i = 0; i < n; i++) {
    const c = Actor.client(Trio)()
    const r = yield* ((c as any).order() as Effect.Effect<string>)
    seen[r] = (seen[r] ?? 0) + 1
  }
  return seen
})
// (Decision 293 dropped order between messages, timers included: the oracle is now that every invocation ends, by one
// of the two tied timers, none lost; TestRuntime still takes the first of equal times.)
const tied = (seen: Record<string, number>) => (seen["a"] ?? 0) + (seen["b"] ?? 0)
const adv1 = check("ADV53-1 timers due at one time each end, none lost, on Effect Cluster and memory when a timer due later is pending", Effect.gen(function* () {
  const rt = new TestRuntime().register(trio as never)
  const fiber = Effect.runFork((rt.messageClient(Trio as never, Actor.idFor(Trio)() as never) as any)({ _tag: "order", argument: undefined }) as Effect.Effect<string>)
  yield* Effect.sleep(10)
  rt.advance(100)
  const rtOrder = yield* Effect.exit(Effect.timeout(Fiber.join(fiber), "2 seconds"))
  const memory = yield* (orders(200).pipe(Effect.provide(ShemProvider.host(trio as never).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<Record<string, number>>)
  const cluster = yield* (orders(200).pipe(Effect.provide(ShemProvider.host(trio as never).pipe(Layer.provideMerge(ShemCluster.provider),
    Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore)))) as Effect.Effect<Record<string, number>>)
  assert.deepEqual({ testRuntime: Exit.isSuccess(rtOrder) ? rtOrder.value : "failed", memory: tied(memory), cluster: tied(cluster) },
    { testRuntime: "a", memory: 200, cluster: 200 })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
