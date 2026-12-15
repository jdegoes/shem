/**
 * Limits the Effect Cluster provider had inside Shem's core, lifted when
 * it moved here (decision 247), on Effect's in-process TestRunner. Prints
 * `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 * Across real runners, test/e2e.mjs checks the rest (failover, restarts).
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Scope } from "effect"
import * as Ch from "effect/Channel"
import { TestRunner } from "effect/cluster"
import { Actor, Invocation, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { Alarm, alarm, Shouter, shouter, Ticker, ticker, upper } from "../src/app.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "20 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const onCluster = (app: Layer.Layer<any, any, any>, store: Layer.Layer<ShemProvider.Store> = ShemProvider.memoryStore) =>
  app.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(TestRunner.layer), Layer.provide(store)) as Layer.Layer<any>

// ---------------------------------------------------------------- L1
// Before: a streaming method's elements reached an Effect caller only with the call's end (the `ShemCall`
// entity collected them). Now the caller polls its `ShemCall` entity, which hands each element on as it arrives.
const l1 = check("L1 a streaming method's elements reach an Effect caller as they are yielded, not with the end", Effect.gen(function* () {
  const t0 = Date.now()
  const seen = yield* Effect.gen(function* () {
    const t = Actor.client(Ticker)()
    return Array.from(yield* Ch.runCollect(Ch.map(t.count({ to: 3, gap: 400 }), (n: number) => ({ n, at: Date.now() - t0 }))))
  }).pipe(Effect.provide(onCluster(ShemProvider.host(ticker))))
  assert.deepEqual(seen.map((s) => s.n), [1, 2, 3])
  // (the first heard at least a gap before the last: all three with the end would come within a few ms. Times from
  // t0, which includes the provider's start, a loaded machine's 600 ms, judged nothing)
  assert.ok(seen[2]!.at - seen[0]!.at >= 400, `elements at ${seen.map((s) => s.at).join(", ")} ms`)
}) as never)

// ---------------------------------------------------------------- L2
// Before: a receipt lasted as long as its `ShemCall` entity's memory: once its runner (here, its provider) ended,
// re-attaching waited for ever. Now the entity keeps the end in the store, and a later provider answers it.
const l2 = check("L2 a receipt outlives the provider that took it: a later provider over the same store answers it", Effect.scoped(Effect.gen(function* () {
  const store = Layer.succeedContext(yield* Layer.build(ShemProvider.memoryStore)) as Layer.Layer<ShemProvider.Store>
  const app = ShemProvider.host(alarm)
  const scope = yield* Scope.make()
  const ctx = yield* Layer.buildWithScope(onCluster(app, store), scope)
  const receipt = yield* (Effect.gen(function* () {
    const a = Actor.client(Alarm)()
    const r = yield* a.ring.submit({ millis: 100 })
    assert.equal(yield* (yield* Invocation.attach(Alarm)(r)), "rang")
    return r
  }).pipe(Effect.provideContext(ctx)) as Effect.Effect<Invocation.Receipt<any>>)
  yield* Scope.close(scope, Exit.void)
  const again = yield* (Effect.timeout(Effect.flatMap(Invocation.attach(Alarm)(receipt), (c) => c as unknown as Effect.Effect<string>), "5 seconds").pipe(Effect.provide(onCluster(app, store))) as Effect.Effect<string, unknown>)
  assert.equal(again, "rang")
})) as never)

// ---------------------------------------------------------------- L3
// Before: a function call ran in the process of the actor that made it, and elements sent to it went to the
// process holding the actor then. Now each call is an entity (`ShemFn`) placed by the cluster, and its elements
// are messages to that entity, wherever it runs (one runner here; test/e2e.mjs spreads them).
const l3 = check("L3 a function that receives gets its elements through its own entity", Effect.gen(function* () {
  const out = yield* Effect.gen(function* () {
    const s = Actor.client(Shouter)()
    return yield* Effect.all([s.shout({ words: ["a", "b"] }), s.shout({ words: ["c"] }), s.shout({ words: [] })], { concurrency: "unbounded" })
  }).pipe(Effect.provide(onCluster(ShemProvider.host(shouter).pipe(Layer.provide(upper)))))
  assert.deepEqual(out, ["A B", "C", ""])
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* l1
  yield* l2
  yield* l3
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
