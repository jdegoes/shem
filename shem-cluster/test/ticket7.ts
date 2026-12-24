/**
 * Ticket 7: a receipt whose handle was never submitted, attached with `Invocation.attach`, ends as it does on memory and
 * SQLite: at once, failing with `ReceiptNotFound` (ticket 32; interrupted before it), one that awaits an end and one
 * that streams. On Cluster it polled a `ShemCall` entity
 * nothing would ever complete, and waited for ever. Prints `ok - <name>` or `not ok - <name>`; any failure exits
 * non-zero.
 */
import { Cause, Context, Effect, Exit, Layer, Logger, Schema, Scope } from "effect"
import * as Ch from "effect/Channel"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Actor, Invocation, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"
import { tempDir } from "./temp.js"

const R = Actor.define("ticket7r", { methods: { count: { result: Schema.Number }, nums: { emits: Schema.Number } } })
const r = Actor.implement(R)({ methods: { count: ({ succeed }) => [succeed(7)], nums: ({ emit, succeed }) => [emit(1), succeed()] } })

/** What attaching to a never-submitted handle of each method gives, within five seconds. */
const outcomes = (ctx: Context.Context<never>) => Effect.gen(function* () {
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.provide(e, ctx) as Effect.Effect<X, unknown>
  const actor = { actor: "ticket7r", key: "arg:" }
  const shown = (exit: Exit.Exit<unknown, unknown>) => Exit.isSuccess(exit) ? `succeeded with ${JSON.stringify(exit.value)}`
    : Cause.hasInterruptsOnly(exit.cause) ? "interrupted"
    : Cause.squash(exit.cause) instanceof Invocation.ReceiptNotFound ? "ReceiptNotFound" : `failed: ${String(Cause.squash(exit.cause)).split("\n")[0]}`
  const count = yield* Effect.exit(inCtx(Effect.timeout(Effect.flatMap(Invocation.attach(R)(Schema.decodeUnknownSync(Invocation.receiptSchema(R.methods.count))(
    { actor, method: "count", handle: "c-never-submitted" })), (call) => call), "5 seconds")))
  const nums = yield* Effect.exit(inCtx(Effect.timeout(Effect.flatMap(Invocation.attach(R)(Schema.decodeUnknownSync(Invocation.receiptSchema(R.methods.nums))(
    { actor, method: "nums", handle: "c-never-submitted-too" })), (call) => Ch.runCollect(call)), "5 seconds")))
  return `count: ${shown(count)}; nums: ${shown(nums)}`
})

const built = <X>(layer: Layer.Layer<X, unknown, never>, body: (ctx: Context.Context<never>) => Effect.Effect<string, unknown>) => Effect.gen(function* () {
  const scope = yield* Scope.make()
  const ctx = (yield* Layer.buildWithScope(layer as unknown as Layer.Layer<never>, scope)) as Context.Context<never>
  const out = yield* body(ctx)
  yield* Scope.close(scope, Exit.void)
  return out
})

const run = Effect.gen(function* () {
  const memory = yield* built(ShemProvider.host(r).pipe(Layer.provideMerge(ShemProvider.memory)) as never, outcomes)
  const dir = tempDir(join(tmpdir(), "shem-ticket7-"))
  const sqlite = yield* built(ShemProvider.host(r).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(ShemProvider.sqliteStore(join(dir, "shem.db")))) as never, outcomes)
  rmSync(dir, { recursive: true, force: true })
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  const cluster = yield* built((ShemProvider.host(r) as Layer.Layer<never, never, any>).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
    Layer.provide(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config))), Layer.provide(Logger.layer([]))) as never, outcomes)
  const want = "count: ReceiptNotFound; nums: ReceiptNotFound"
  const ok = memory === want && sqlite === want && cluster === want
  console.log(`${ok ? "ok" : "not ok"} - ticket 7: a receipt never submitted fails with ReceiptNotFound, at once, on memory, SQLite and Cluster alike${ok ? "" : `\n  memory: ${memory}\n  SQLite: ${sqlite}\n  Cluster: ${cluster}`}`)
  return ok
})
const ok = await Effect.runPromise(run)
process.exit(ok ? 0 : 1)
