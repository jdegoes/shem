/**
 * Adversarial regressions, pass 52, on Effect Cluster (the Cluster checks of
 * code/shem/test/adversarial52.ts): each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import { TestRunner } from "effect/cluster"
import { Actor, ShemProvider, TestRuntime, Timer, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "30 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV52-1
// Two timers due at the same time (two sleeps of one length started in one turn: host.ts `begin` gives both
// the same `at`) end in the order they were scheduled on TestRuntime (runtime.ts `advance` takes the first of
// equal times), so a test there always sees the first one win. On the providers either may end first:
// - Effect Cluster (about 5 in 100): ClusterProvider.ts `transport.schedule` forks, per timer, a fiber that
//   sleeps `at - Date.now()` (read again at each fork: the later timer may sleep a millisecond less) and then
//   sends `Fire` with `discard` straight to the entity's client, not through `ordered` (the per-destination
//   chain every other send to an actor takes), so the two Fires race to the entity.
// - memory (about 1 in 100): local.ts `wait` reads `Date.now()` again for each timer's setTimeout delay, so
//   when the clock ticks between the two, the later-scheduled timer gets the shorter delay and fires first.
// (Cloudflare, since decision 233, about 1 in 2: shem-cloudflare/test/adversarial52.mjs.)
const Pair = Actor.define("adv52pair", { methods: { order: { result: Schema.String } } })
const pair = Actor.implement(Pair)({
  methods: {
    order: Method.implement(Pair.methods.order)({
      calls: { a: Call.one(Timer.Sleep), b: Call.one(Timer.Sleep) },
      on: {
        // "a" is scheduled first: it ends first, and the invocation succeeds "a"
        start: ({ request }: any) => [request.a({ millis: 30 }), request.b({ millis: 30 })],
        response: { a: ({ succeed }: any) => [succeed("a")], b: ({ succeed }: any) => [succeed("b")] }
      }
    } as never)
  }
} as never)
const orders = (n: number) => Effect.gen(function* () {
  const seen: Record<string, number> = {}
  for (let i = 0; i < n; i++) {
    const c = Actor.client(Pair)()
    const r = yield* ((c as any).order() as Effect.Effect<string>)
    seen[r] = (seen[r] ?? 0) + 1
  }
  return seen
})
// (Decision 293 dropped order between messages, timers included: the oracle is now that every invocation ends, by one
// of its two tied timers, none lost; TestRuntime still takes the first of equal times.)
const tied = (seen: Record<string, number>) => (seen["a"] ?? 0) + (seen["b"] ?? 0)
const adv1 = check("ADV52-1 timers due at the same time each end, none lost, on memory and Effect Cluster", Effect.gen(function* () {
  // TestRuntime: the first of equal times
  const rt = new TestRuntime().register(pair as never)
  const fiber = Effect.runFork((rt.messageClient(Pair as never, Actor.idFor(Pair)() as never) as any)({ _tag: "order", argument: undefined }) as Effect.Effect<string>)
  yield* Effect.sleep(10)
  rt.advance(100)
  const rtOrder = yield* Effect.exit(Effect.timeout(Fiber.join(fiber), "2 seconds"))
  const memory = yield* (orders(100).pipe(Effect.provide(ShemProvider.host(pair as never).pipe(Layer.provideMerge(ShemProvider.memory)))) as Effect.Effect<Record<string, number>>)
  const cluster = yield* (orders(100).pipe(Effect.provide(ShemProvider.host(pair as never).pipe(Layer.provideMerge(ShemCluster.provider),
    Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore)))) as Effect.Effect<Record<string, number>>)
  assert.deepEqual({ testRuntime: Exit.isSuccess(rtOrder) ? rtOrder.value : "failed", memory: tied(memory), cluster: tied(cluster) },
    { testRuntime: "a", memory: 100, cluster: 100 })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv1
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
