/**
 * Adversarial regressions, pass 122, on Effect Cluster. Prints `ok - <name>` or `not ok - <name>` per check; any
 * failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Context, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Invocation, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "60 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV122-C1
// A submitted invocation was lost when its process ended right after `submit` answered. The guide calls a receipt
// durable (`const receipt = yield* c.add.submit({ by: 5 })   // durable; data`, G1), and memory and SQLite keep a
// submitted invocation's invoke with its client record until its actor has it, re-sending it after a restart. Cluster's
// `submit` saved the receipt's record and answered at once, its invoke handed to the cluster later, by a forked send:
// with a message storage whose write takes any time (SQL's), a process that ended right after the receipt was given
// left a receipt whose invocation never ran, and attaching to it waited for ever. It now answers once its actor has the
// invoke, as `trigger` and a creation do.
// Here: the message storage's `saveRequest` takes 30 ms (as a database's write); the runner dies the moment `submit`
// answers (from then on nothing reaches either storage); a second runner over the same storage attaches to the receipt.
const Counter = Actor.define("adv122ccounter", { make: { r: Schema.String }, methods: { add: { argument: { by: Schema.Number }, result: Schema.Number }, get: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number, methods: {
    add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }),
    get: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }) }
})
const advC1 = Effect.gen(function* () {
  const storeScope = yield* Scope.make()
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(ShardingConfig.layer())) as unknown as Layer.Layer<never>, storeScope)
  const store = Context.get(base as any, ShemProvider.Store as any) as ShemProvider.Store["Service"]
  const messages = Context.get(base as any, MessageStorage.MessageStorage as any) as any
  // (a death: from it until the next runner is built, nothing reaches either storage; a request's save takes 30 ms)
  const gate = { frozen: false }
  for (const k of Object.keys(messages)) {
    const f = messages[k]
    if (typeof f === "function" && k !== "withTransaction") messages[k] = (...a: Array<any>) => {
      const real = Effect.suspend(() => gate.frozen ? Effect.never : f.apply(messages, a))
      return gate.frozen ? Effect.never : k === "saveRequest" ? Effect.andThen(Effect.sleep("30 millis"), real) : real
    }
  }
  const dying: ShemProvider.Store["Service"] = {
    ...store,
    save: (id, v) => Effect.suspend(() => gate.frozen ? Effect.void : store.save(id, v)),
    ...(store.remove ? { remove: (id: string) => Effect.suspend(() => gate.frozen ? Effect.void : store.remove!(id)) } : {}),
    ...(store.swap ? { swap: (id: string, e: string | undefined, n: string | undefined) => Effect.suspend(() => gate.frozen ? Effect.succeed(true) : store.swap!(id, e, n)) } : {})
  }
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)))
  const build = (scope: Scope.Scope) => Layer.buildWithScope(ShemProvider.host(counter).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
    Layer.provide(Layer.succeedContext(Context.add(base as any, ShemProvider.Store as any, dying as never) as any)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope)
  // (a dead runner's close never finishes, its storage frozen: given up after a while on purpose, as a process that
  // died never stops; the next runner starts over the same storage)
  const closeDetached = (s: Scope.Closeable) => Effect.flatMap(Effect.forkDetach(Scope.close(s, Exit.void)), (f) => Effect.ignore(Effect.timeout(Fiber.await(f), "3 seconds")))
  // the first runner gives the receipt, and dies at once
  let scope = yield* Scope.make()
  let ctx = yield* build(scope)
  const inCtx = <X>(e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
  const receipt = yield* inCtx(Effect.gen(function* () {
    const c = Actor.client(Counter)({ r: "x" })
    return yield* c.add.submit({ by: 5 })
  }))
  gate.frozen = true
  yield* closeDetached(scope)
  yield* Effect.sleep("100 millis")
  // the second attaches to the receipt
  gate.frozen = false
  scope = yield* Scope.make()
  ctx = yield* build(scope)
  const ended = yield* Effect.exit(Effect.timeout(inCtx(Effect.flatMap(Invocation.attach(Counter)(receipt), (call) => call)), "8 seconds"))
  const value = yield* Effect.exit(Effect.timeout(inCtx(Actor.client(Counter)({ r: "x" }).get()), "4 seconds"))
  yield* closeDetached(scope)
  yield* closeDetached(storeScope)
  assert.ok(Exit.isSuccess(ended) && ended.value === 5, `the receipt's invocation, acknowledged before the runner died, ended with 5 (it ended ${String(Exit.isSuccess(ended) ? ended.value : ended.cause)})`)
  assert.ok(Exit.isSuccess(value) && value.value === 5, `the counter holds 5 (it holds ${String(Exit.isSuccess(value) ? value.value : value.cause)})`)
}) as unknown as Effect.Effect<void, unknown, never>

Effect.runPromise(Effect.gen(function* () {
  yield* check("ADV122-C1 a submitted invocation survives its process ending right after submit answers", advC1)
}) as Effect.Effect<void>).then(() => process.exit(failed ? 1 : 0), (e) => { console.error(e); process.exit(1) })
