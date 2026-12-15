/**
 * Adversarial regressions, pass 48, on Effect Cluster (the Cluster checks of
 * code/shem/test/adversarial48.ts): each check is a bug an adversarial read
 * found (it failed before its fix). Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import { TestRunner } from "effect/cluster"
import { Actor, Fn, ShemProvider, Timer, Workspace, Call } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "8 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV48-2
// "A provider lives as long as its Layer's scope: when that ends, its running calls are interrupted and it
// writes nothing more to its store" (the guide, Providers). Decision 220 made memory and SQLite interrupt the
// function calls still running (LocalSystem `stop` interrupts each port), and made Cluster write nothing more,
// but Cluster's finalizer (ClusterProvider.ts, `provider`: `Effect.addFinalizer(... stopped = true)`) only sets
// the flag: each call runs on a fiber forked with `Effect.runForkWith(services)` (`run`, in `send`'s "function"
// case), detached from the provider's scope and kept in `calls`, which nothing interrupts. So a function an actor
// called keeps running, and completes its side effect, after its provider is gone.
// (judged on states, not times: the scope ends once the call has started, and the call, a minute long, can only end
// by its interruption; under load the scope's end took longer than a 300 ms call, which then ended first)
const slowLog: Array<string> = []
const Slow = Fn.define("adv48.slow", {})
const slow = Fn.implement(Slow)(() => Effect.sync(() => { slowLog.push("started") }).pipe(
  Effect.andThen(Effect.sleep("60 seconds")),
  Effect.andThen(Effect.sync(() => { slowLog.push("done") })),
  Effect.onInterrupt(() => Effect.sync(() => { slowLog.push("interrupted") }))))
/** Waits until `ok()` holds, for at most 3 s. */
const until = (ok: () => boolean) => Effect.gen(function* () {
  const end = Date.now() + 3000
  while (!ok() && Date.now() < end) yield* Effect.sleep("10 millis")
})
const Boss = Actor.define("adv48boss", { methods: { go: {} } })
const boss = Actor.implement(Boss)({ calls: { s: Call.one(Slow) }, methods: { go: ({ request }) => [request.s(undefined)] } })
const adv2 = check("ADV48-2 Cluster: a function call still running when the provider's scope ends is interrupted, as on memory", Effect.gen(function* () {
  const run = (env: Layer.Layer<any, never, never>) => Effect.gen(function* () {
    slowLog.length = 0
    yield* (Effect.gen(function* () {
      const c = Actor.client(Boss)()
      yield* c.go.trigger()
      yield* until(() => slowLog.includes("started"))   // the call is running when the scope ends
    }).pipe(Effect.provide(env)) as Effect.Effect<void>)
    yield* until(() => slowLog.length > 1)
    return [...slowLog]
  })
  const app = ShemProvider.host(boss).pipe(Layer.provide(slow))
  const memory = yield* run(app.pipe(Layer.provideMerge(ShemProvider.memory)) as never)
  const cluster = yield* run(app.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(ShemProvider.memoryStore)) as never)
  assert.deepEqual({ memory, cluster }, { memory: ["started", "interrupted"], cluster: ["started", "interrupted"] })
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv2
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
