/**
 * Adversarial checks, pass 115, on Effect Cluster: a receipt rebuilt from its parts (decision 271), with another
 * method's name and the handle of a submitted invocation, attached with `Invocation.attach`. Pass 114 made memory and
 * SQLite end such a call interrupted, as a handle never submitted does there (decision 303); ticket 32 made every
 * provider fail it with `ReceiptNotFound` instead. Prints `ok - <name>` or
 * `not ok - <name>` per check; any failure exits non-zero.
 */
import { Cause, Context, Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Invocation, ShemProvider, Timer, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const METHODS = ["count", "label", "nums", "words"] as const
type M = typeof METHODS[number]
const R = Actor.define("adv115cr", { methods: { count: { result: Schema.Number }, label: { result: Schema.String }, nums: { emits: Schema.Number }, words: { emits: Schema.String } } })
const later = { t: Call.one(Timer.Sleep) }
const r = Actor.implement(R)({
  methods: {
    count: Method.implement(R.methods.count)({ calls: later, on: { start: ({ request }) => [request.t({ millis: 60 })], response: { t: ({ succeed }) => [succeed(7)] } } }),
    label: Method.implement(R.methods.label)({ calls: later, on: { start: ({ request }) => [request.t({ millis: 60 })], response: { t: ({ succeed }) => [succeed("seven")] } } }),
    nums: Method.implement(R.methods.nums)({ calls: later, on: { start: ({ request, emit }) => [emit(1), request.t({ millis: 60 })], response: { t: ({ emit, succeed }) => [emit(2), succeed()] } } }),
    words: Method.implement(R.methods.words)({ calls: later, on: { start: ({ request, emit }) => [emit("a"), request.t({ millis: 60 })], response: { t: ({ emit, succeed }) => [emit("b"), succeed()] } } })
  }
})

const run = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  const env = (ShemProvider.host(r) as Layer.Layer<never, never, any>).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
    Layer.provide(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config))), Layer.provide(Logger.layer([])))
  const ctx = (yield* Layer.buildWithScope(env as unknown as Layer.Layer<never>, scope)) as Context.Context<never>
  const inCtx = <X>(eff: Effect.Effect<X, unknown, any>) => Effect.provide(eff, ctx) as Effect.Effect<X, unknown>
  const wrong: Array<string> = []
  const body = Effect.gen(function* () {
    const c = Actor.client(R)()
    for (const handleOf of METHODS) for (const receiptOf of METHODS) {
      if (handleOf === receiptOf) continue
      const parts0 = (x: { readonly actor: Actor.Id<string>; readonly handle: string }) => ({ actor: x.actor, handle: x.handle })
      const submitted = yield* inCtx(handleOf === "count" ? Effect.map(c.count.submit(), parts0) : handleOf === "label" ? Effect.map(c.label.submit(), parts0)
        : handleOf === "nums" ? Effect.map(c.nums.submit(), parts0) : Effect.map(c.words.submit(), parts0))
      yield* Effect.sleep("300 millis")
      const parts = { actor: { actor: submitted.actor.actor, key: submitted.actor.key }, method: receiptOf as M, handle: submitted.handle }
      const attach = Invocation.attach(R)
      const heard: Effect.Effect<unknown, unknown, any> =
        receiptOf === "count" ? Effect.flatMap(attach(Schema.decodeUnknownSync(Invocation.receiptSchema(R.methods.count))(parts)), (call) => call)
        : receiptOf === "label" ? Effect.flatMap(attach(Schema.decodeUnknownSync(Invocation.receiptSchema(R.methods.label))(parts)), (call) => call)
        : receiptOf === "nums" ? Effect.flatMap(attach(Schema.decodeUnknownSync(Invocation.receiptSchema(R.methods.nums))(parts)), (call) => Ch.runCollect(call))
        : Effect.flatMap(attach(Schema.decodeUnknownSync(Invocation.receiptSchema(R.methods.words))(parts)), (call) => Ch.runCollect(call))
      const exit = yield* Effect.exit(inCtx(Effect.timeout(heard, "5 seconds")))
      const shown = Exit.isSuccess(exit) ? `succeeded with ${JSON.stringify(exit.value)}` : Cause.hasInterruptsOnly(exit.cause) ? "interrupted"
        : Cause.squash(exit.cause) instanceof Invocation.ReceiptNotFound ? "ReceiptNotFound" : `failed: ${String(exit.cause).split("\n")[0]}`
      if (shown !== "ReceiptNotFound") wrong.push(`${receiptOf} receipt / ${handleOf} handle: ${shown}`)
    }
    if (wrong.length > 0) return yield* Effect.fail(`${wrong.length} of 12 not ReceiptNotFound:\n${wrong.join("\n")}`)
  })
  yield* Effect.ensuring(body, Scope.close(scope, Exit.void))
})

const quiet = <X, Er>(body: Effect.Effect<X, Er>): Effect.Effect<X, Er> => Effect.suspend(() => {
  const saved = { log: console.log, error: console.error, warn: console.warn }
  console.log = () => {}; console.error = () => {}; console.warn = () => {}
  return Effect.ensuring(body, Effect.sync(() => { Object.assign(console, saved) }))
})
await Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV115-C1 a receipt rebuilt with another method's name fails with ReceiptNotFound, as on memory and SQLite (noted under decision 297: not documented for Cluster)", quiet(run) as Effect.Effect<void, unknown, never>, "120 seconds")
}))
process.exit(failed ? 1 : 0)
