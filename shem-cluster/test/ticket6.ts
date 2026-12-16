/**
 * Ticket 6, Cluster's part: over a `Store` that cannot list its ids (no `ids`), what an actor sent is not lost when its
 * runner stops after the actor saved the turn and before the cluster took its sends, and goes out when the next
 * provider starts, without another message reaching that actor. Hosting a type wakes each stored actor whose outbox
 * holds sends only where the store lists its ids (adversarial pass 123); without them, such an actor sent again only
 * when a message next reached it. Each case is adversarial pass 123's, over the same store without `ids`: (a) a
 * trigger whose turn sends a triggered request, the runner stopping right after; (b) a submit whose turn holds the
 * receipt's end in its outbox, the runner stopping the moment that turn is saved. Prints `ok - <name>` or
 * `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Context, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Invocation, ShemProvider, Call } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "120 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

const Counter = Actor.define("ticket6counter", { make: { r: Schema.String }, methods: { add: { argument: { by: Schema.Number }, result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number, methods: { add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }) },
  on: { start: () => ({ state: 0 }) }
})
const Note = Actor.define("ticket6note", { make: { r: Schema.String }, methods: { note: { argument: { n: Schema.Number } }, get: { result: Schema.Number } } })
const note = Actor.implement(Note)({
  state: Schema.Number, methods: { note: ({ state, argument }) => ({ state: state + argument.n }), get: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 0 }) }
})
const Poker = Actor.define("ticket6poker", { make: { r: Schema.String }, methods: { poke: { argument: { n: Schema.Number } } } })
const poker = Actor.implement(Poker)({
  calls: { note: Call.one(Note.methods.note) },
  methods: { poke: ({ argument, trigger }) => [trigger.note({ n: argument.n }, Actor.idFor(Note)({ r: "n" }))] }
})

/** Runners over one message storage (its `saveRequest` slow, as a database's write under load) and one store without `ids`. */
const slowRunner = Effect.gen(function* () {
  const storeScope = yield* Scope.make()
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(ShardingConfig.layer())) as unknown as Layer.Layer<never>, storeScope)
  const store = Context.get(base as any, ShemProvider.Store as any) as ShemProvider.Store["Service"]
  const messages = Context.get(base as any, MessageStorage.MessageStorage as any) as any
  const saveRequest = messages.saveRequest
  messages.saveRequest = (...a: Array<any>) => Effect.andThen(Effect.sleep("300 millis"), saveRequest.apply(messages, a))
  const hook: { afterSave?: (id: string, v: string) => void } = {}
  // (no `ids`: the store cannot list what it holds)
  const idless: ShemProvider.Store["Service"] = { save: (id, v) => Effect.tap(store.save(id, v), () => Effect.sync(() => { hook.afterSave?.(id, v) })), load: (id) => store.load(id), remove: (id) => store.remove?.(id) ?? Effect.void, swap: (id, e, n) => store.swap!(id, e, n) }
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)))
  const build = (scope: Scope.Scope) => Layer.buildWithScope(ShemProvider.host(counter, note, poker).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
    Layer.provide(Layer.succeedContext(Context.add(base as any, ShemProvider.Store as any, idless as never) as any)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope)
  const closeDetached = (s: Scope.Closeable) => Effect.flatMap(Effect.forkDetach(Scope.close(s, Exit.void)), (f) => Effect.flatMap(Effect.timeoutOption(Fiber.await(f), "5 seconds"),
    (o) => o._tag === "None" ? Effect.die(new Error("a runner's scope did not finish closing in 5 s: the next runner would overlap it")) : Effect.void))
  return { hook, build, closeDetached, storeScope }
})
const inside = <X>(ctx: Context.Context<never>, e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>

const sends = Effect.gen(function* () {
  const { build, closeDetached, storeScope } = yield* slowRunner
  let scope = yield* Scope.make()
  let ctx = yield* build(scope)
  yield* inside(ctx, Actor.client(Poker)({ r: "p" }).poke.trigger({ n: 7 }))
  yield* closeDetached(scope)
  scope = yield* Scope.make()
  ctx = yield* build(scope)
  // (the triggered request arrives once the poker's sends are sent again; the poker is never used)
  let held = -1
  for (let i = 0; i < 20 && held !== 7; i++) {
    yield* Effect.sleep("300 millis")
    held = yield* inside(ctx, Actor.client(Note)({ r: "n" }).get())
  }
  yield* closeDetached(scope)
  yield* closeDetached(storeScope)
  assert.equal(held, 7, `the note the triggered poker sent arrived after its runner stopped (the note holds ${held})`)
}) as unknown as Effect.Effect<void, unknown, never>

const receipt = Effect.gen(function* () {
  const { hook, build, closeDetached, storeScope } = yield* slowRunner
  let scope = yield* Scope.make()
  let ctx = yield* build(scope)
  let stopping: Fiber.Fiber<void> | undefined
  const first = scope
  hook.afterSave = (id, v) => {
    if (stopping === undefined && id.startsWith("ticket6counter/") && v.includes("\"out\":[{")) stopping = Effect.runFork(Scope.close(first, Exit.void))
  }
  const r = yield* inside(ctx, Actor.client(Counter)({ r: "s" }).add.submit({ by: 5 }))
  for (let i = 0; i < 100 && stopping === undefined; i++) yield* Effect.sleep("20 millis")
  const stopped = stopping !== undefined
  if (stopping) { const o = yield* Effect.timeoutOption(Fiber.await(stopping), "5 seconds"); if (o._tag === "None") return yield* Effect.die(new Error("the stopped runner did not finish closing in 5 s: the next runner would overlap it")) }
  hook.afterSave = undefined
  scope = yield* Scope.make()
  ctx = yield* build(scope)
  const ended = yield* Effect.exit(Effect.timeout(inside(ctx, Effect.flatMap(Invocation.attach(Counter)(r), (call) => call)), "8 seconds"))
  yield* closeDetached(scope)
  yield* closeDetached(storeScope)
  assert.ok(stopped, "the first runner stopped right after the counter saved its turn")
  assert.ok(Exit.isSuccess(ended) && ended.value === 5, `the receipt, whose invocation ran before its runner stopped, ended with 5 (it ended ${String(Exit.isSuccess(ended) ? ended.value : ended.cause)})`)
}) as unknown as Effect.Effect<void, unknown, never>

await Effect.runPromise(Effect.gen(function* () {
  yield* check("ticket 6 (a store without ids): a triggered request a triggered actor sent arrives after its runner stops, the sender never used again", sends)
  yield* check("ticket 6 (a store without ids): a receipt ends after its actor's runner stops right after the invocation's turn is saved", receipt)
}))
process.exit(failed ? 1 : 0)
