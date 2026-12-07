/**
 * Adversarial regressions, pass 106, on Effect Cluster: each check is a bug the per-sender order property (now the
 * delivery property, test/properties-delivery.ts, and code/shem/test/properties/delivery.ts) found. Prints
 * `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Child, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
/** Effect Cluster as its TestRunner assembles it, its message storage and Shem's store kept across a restart. */
const clusterLayer = (hosted: Layer.Layer<never, never, any>) => Effect.gen(function* () {
  const storeScope = yield* Scope.make()
  const store = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(ShardingConfig.layer())) as unknown as Layer.Layer<never>, storeScope)
  let scope = yield* Scope.make()
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(ShardingConfig.layer()))
  const build = () => Layer.buildWithScope(hosted.pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner), Layer.provide(Layer.succeedContext(store)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope)
  let ctx = yield* build()
  return {
    inCtx: <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>,
    restart: Effect.gen(function* () { yield* Scope.close(scope, Exit.void); scope = yield* Scope.make(); ctx = yield* build() }),
    close: Effect.suspend(() => Effect.andThen(Scope.close(scope, Exit.void), Scope.close(storeScope, Exit.void)))
  }
})

// ---------------------------------------------------------------- ADV106-6
// An actor's turn that emits three elements and ends (`do: [emit(0), emit(1), emit(2), succeed(3)]`) saves the four
// wires in its outbox and hands them to the cluster one after another (shem-cluster.ts `ordered`). A runner that stops
// while they are on their way may have persisted the first but not delivered it; the next runner restores the actor
// and sends its outbox again under the same ids, and the message storage delivers its copy of the first only when it
// next polls, after the later three. Pass 106 held back early wires per sender to keep them in order; decision 293
// dropped order between messages (a stream's elements and end included), so the oracle is now: the caller hears the
// end once, and no element twice, across a restart. (An element that arrives after its stream's end has no child left
// to hear it: decision 293 accepts that.)
const Feeder = Actor.define("adv106feeder", { make: { r: Schema.String }, methods: { feed: { yields: Schema.Number, result: Schema.Number } } })
const feeder = Actor.implement(Feeder)({ methods: { feed: ({ emit, succeed }) => [emit(0), emit(1), emit(2), succeed(3)] } })
const Parent = Actor.define("adv106parent", { make: { r: Schema.String }, methods: { go: { result: Schema.String }, heard: { result: Schema.Array(Schema.String) } } })
const parent = Actor.implement(Parent)({
  state: Schema.Array(Schema.String), init: () => [],
  methods: {
    go: Child.invocation(Parent.methods.go, {
      state: Schema.Array(Schema.String), init: () => [],
      children: { feed: Child.one(Feeder.methods.feed) },
      on: {
        start: ({ call, self }) => [call("feed", undefined, Actor.upsert(Feeder)({ r: JSON.parse(self.key.replace(/^upsert:/, "")).r as string }))],
        yielded: { feed: ({ state, input }) => ({ state: [...state, `element ${String((input as { value?: unknown }).value ?? input)}`] }) },
        done: { feed: ({ state, succeed }) => [succeed([...state, "end"].join(", "))] }
      }
    }),
    heard: ({ state, succeed }) => [succeed(state)]
  },
  on: { served: { go: ({ state, input }) => ({ state: [...state, input.ok ? input.result : "interrupted"] }) } }
})
const adv6 = check("ADV106-6 Cluster: an actor's stream reaches its caller's end once, no element twice, across a runner restart", Effect.gen(function* () {
  const cl = yield* clusterLayer(ShemProvider.host(feeder, parent) as never)
  const results: Array<string> = []
  for (let i = 0; i < 3; i++) {
    const r = `adv106-${i}-${Date.now()}`
    yield* cl.inCtx(Effect.flatMap(Actor.client(Parent)({ r }), (p) => p.go.trigger()))
    yield* cl.restart   // (while the elements are on their way)
    let heard: ReadonlyArray<string> = []
    const t0 = Date.now()
    for (let t = 0; t < 3000 && heard.length === 0; t++) { heard = (yield* cl.inCtx(Effect.flatMap(Actor.client(Parent)({ r }), (p) => p.heard()))) as ReadonlyArray<string>; if (heard.length === 0) yield* Effect.sleep("10 millis") }
    results.push(heard.join(" | "))
    if (process.env.ADV106_DEBUG) console.error(`# run ${i}: heard after ${Date.now() - t0} ms`)
  }
  yield* cl.close
  const wrong = results.filter((r) => { const parts = r.split(", "); return parts.at(-1) !== "end" || parts.filter((p) => p === "end").length !== 1 || new Set(parts).size !== parts.length || parts.some((p) => !["element 0", "element 1", "element 2", "end"].includes(p)) })
  assert.deepEqual(wrong, [], "after a restart, the caller heard its stream's end other than once, or an element twice")
}) as never)

Effect.runPromise(Effect.gen(function* () {
  yield* adv6
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
