/**
 * Adversarial checks, pass 123, on Effect Cluster. Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Context, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Invocation, ShemProvider, Timer, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "120 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

// ---------------------------------------------------------------- ADV123-C1
// Decision 315's `submit` (answers once its invoke is handed over), checked without finding: a submit to an actor
// busy with an open invocation answers at once; a submit attached at once ends with its value; 40 submits in a row to
// one actor each end once, their sum in the actor; submits to many actors at once all end.
const Counter = Actor.define("adv123ccounter", { make: { r: Schema.String }, methods: {
  add: { argument: { by: Schema.Number }, result: Schema.Number },
  hold: { argument: { ms: Schema.Number }, result: Schema.String },
  get: { result: Schema.Number }
} })
const counter = Actor.implement(Counter)({
  state: Schema.Number, methods: {
    add: ({ state, argument, succeed }) => ({ state: state + argument.by, do: [succeed(state + argument.by)] }),
    hold: Method.implement(Counter.methods.hold)({
      state: Schema.Number, calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ argument, request }) => ({ state: argument.ms, do: [request.t({ millis: argument.ms })] }), response: { t: ({ succeed }) => [succeed("held")] } }
    }),
    get: ({ state, succeed }) => [succeed(state)]
  },
  on: { start: () => ({ state: 0 }) }
})
const c1 = Effect.gen(function* () {
  const lines: Array<string> = []
  const c = Actor.client(Counter)({ r: "busy" })
  // busy: an open invocation
  const holding = yield* Effect.forkChild(c.hold({ ms: 3000 }))
  yield* Effect.sleep("200 millis")
  const t0 = Date.now()
  const r0 = yield* c.add.submit({ by: 1 })
  lines.push(`busy submit fast: ${Date.now() - t0 < 2000}`)
  lines.push(`busy attach: ${yield* Effect.flatMap(Invocation.attach(Counter)(r0), (x) => x)}`)
  // submit, attach at once (a receipt of a streaming-less method, and its `hold`)
  const r1 = yield* c.hold.submit({ ms: 100 })
  lines.push(`hold attach: ${yield* Effect.flatMap(Invocation.attach(Counter)(r1), (x) => x)}`)
  lines.push(`busy hold: ${yield* Fiber.join(holding)}`)
  // many in a row
  const receipts = []
  for (let i = 0; i < 40; i++) receipts.push(yield* c.add.submit({ by: 1 }))
  const ends = yield* Effect.forEach(receipts, (r) => Effect.flatMap(Invocation.attach(Counter)(r), (x) => x), { concurrency: "unbounded" })
  lines.push(`many distinct: ${new Set(ends).size}`)
  lines.push(`get: ${yield* c.get()}`)
  // many actors at once, submitted concurrently
  const fanned = yield* Effect.forEach(Array.from({ length: 30 }, (_, i) => i), (i) => Effect.gen(function* () {
    const k = Actor.client(Counter)({ r: `f${i}` })
    const r = yield* k.add.submit({ by: i })
    return yield* Effect.flatMap(Invocation.attach(Counter)(r), (x) => x)
  }), { concurrency: "unbounded" })
  lines.push(`fan sum: ${fanned.reduce((a, b) => a + b, 0)}`)
  return lines
})
const C1_EXPECTED = ["busy submit fast: true", "busy attach: 1", "hold attach: held", "busy hold: held", "many distinct: 40", "get: 41", "fan sum: 435"]

// ---------------------------------------------------------------- ADV123-C2
// What an actor sent was lost when its runner ended after the actor saved the turn and before the cluster took its
// sends, unless something else reached that actor later. The Cluster README promises "What an input makes an actor
// send is saved with its state and sent after; a restored actor sends again what the cluster may not have taken, under
// the same ids. So a runner killed at any point loses nothing and sends nothing twice" (G1, G2), and the guide "Each
// message is applied at least once ..., none is lost" and "a new provider restores actors on first use, and hosting an
// actor type resumes its pending work" (memory and SQLite restore every stored actor when its type is hosted, G6).
// On Cluster an actor is restored only when a message reaches its entity: one whose last turn's sends were cut off
// was never restored, so a triggered request it sent never arrived, and a receipt it answered waited for ever (G5).
// Hosting an actor type now wakes each stored actor of that type whose outbox holds sends (a persisted `Wake`), and
// the woken actor sends them again under their ids.
// Here the message storage's `saveRequest` takes 300 ms (a database's write under load), and the first runner stops as
// its Layer's scope closes (the documented way): (a) right after a trigger whose turn sends a triggered request
// answers; (b) right after the actor's turn for a submit is saved. A second runner over the same storage never uses the
// sending actor.
const Note = Actor.define("adv123cnote", { make: { r: Schema.String }, methods: { note: { argument: { n: Schema.Number } }, get: { result: Schema.Number } } })
const note = Actor.implement(Note)({
  state: Schema.Number, methods: { note: ({ state, argument }) => ({ state: state + argument.n }), get: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 0 }) }
})
const Poker = Actor.define("adv123cpoker", { make: { r: Schema.String }, methods: { poke: { argument: { n: Schema.Number } } } })
const poker = Actor.implement(Poker)({
  calls: { note: Call.one(Note.methods.note) },
  methods: { poke: ({ argument, request, trigger }) => [trigger.note({ n: argument.n }, Actor.idFor(Note)({ r: "n" }))] }
})
const slowRunner = Effect.gen(function* () {
  const storeScope = yield* Scope.make()
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(ShardingConfig.layer())) as unknown as Layer.Layer<never>, storeScope)
  const store = Context.get(base as any, ShemProvider.Store as any) as ShemProvider.Store["Service"]
  const messages = Context.get(base as any, MessageStorage.MessageStorage as any) as any
  const saveRequest = messages.saveRequest
  messages.saveRequest = (...a: Array<any>) => Effect.andThen(Effect.sleep("300 millis"), saveRequest.apply(messages, a))
  // (called after each save to the store, with its id and value)
  const hook: { afterSave?: (id: string, v: string) => void } = {}
  const watched: ShemProvider.Store["Service"] = { ...store, save: (id, v) => Effect.tap(store.save(id, v), () => Effect.sync(() => { hook.afterSave?.(id, v) })) }
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)))
  const build = (scope: Scope.Scope) => Layer.buildWithScope(ShemProvider.host(counter, note, poker).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
    Layer.provide(Layer.succeedContext(Context.add(base as any, ShemProvider.Store as any, watched as never) as any)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope)
  const closeDetached = (s: Scope.Closeable) => Effect.flatMap(Effect.forkDetach(Scope.close(s, Exit.void)), (f) => Effect.flatMap(Effect.timeoutOption(Fiber.await(f), "5 seconds"),
    (o) => o._tag === "None" ? Effect.die(new Error("a runner's scope did not finish closing in 5 s: the next runner would overlap it")) : Effect.void))
  return { hook, build, closeDetached, storeScope }
})
const inside = <X>(ctx: Context.Context<never>, e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>
const c2a = Effect.gen(function* () {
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
const c2b = Effect.gen(function* () {
  const { hook, build, closeDetached, storeScope } = yield* slowRunner
  let scope = yield* Scope.make()
  let ctx = yield* build(scope)
  // (the first runner stops the moment the counter's turn, holding the receipt's end in its outbox, is saved)
  let stopping: Fiber.Fiber<void> | undefined
  const first = scope
  hook.afterSave = (id, v) => {
    if (stopping === undefined && id.startsWith("adv123ccounter/") && v.includes("\"out\":[{")) stopping = Effect.runFork(Scope.close(first, Exit.void))
  }
  const receipt = yield* inside(ctx, Actor.client(Counter)({ r: "s" }).add.submit({ by: 5 }))
  for (let i = 0; i < 100 && stopping === undefined; i++) yield* Effect.sleep("20 millis")
  const stopped = stopping !== undefined
  if (stopping) { const o = yield* Effect.timeoutOption(Fiber.await(stopping), "5 seconds"); if (o._tag === "None") return yield* Effect.die(new Error("the stopped runner did not finish closing in 5 s: the next runner would overlap it")) }
  hook.afterSave = undefined
  scope = yield* Scope.make()
  ctx = yield* build(scope)
  const ended = yield* Effect.exit(Effect.timeout(inside(ctx, Effect.flatMap(Invocation.attach(Counter)(receipt), (call) => call)), "8 seconds"))
  yield* closeDetached(scope)
  yield* closeDetached(storeScope)
  assert.ok(stopped, "the first runner stopped right after the counter saved its turn")
  assert.ok(Exit.isSuccess(ended) && ended.value === 5, `the receipt, whose invocation ran before its runner stopped, ended with 5 (it ended ${String(Exit.isSuccess(ended) ? ended.value : ended.cause)})`)
}) as unknown as Effect.Effect<void, unknown, never>
// ---------------------------------------------------------------- ADV123-C3
// A call triggered at a time (`triggerAt(at)`) is kept as a persisted `DeliverLater`. Its acknowledgement and a stop right after.
const c3 = Effect.gen(function* () {
  const { build, closeDetached, storeScope } = yield* slowRunner
  let scope = yield* Scope.make()
  let ctx = yield* build(scope)
  yield* inside(ctx, Actor.client(Note)({ r: "sched" }).note.triggerAt(new Date(Date.now() + 500), { n: 3 }))
  yield* closeDetached(scope)
  scope = yield* Scope.make()
  ctx = yield* build(scope)
  let held = -1
  for (let i = 0; i < 20 && held !== 3; i++) {
    yield* Effect.sleep("300 millis")
    held = yield* inside(ctx, Actor.client(Note)({ r: "sched" }).get())
  }
  yield* closeDetached(scope)
  yield* closeDetached(storeScope)
  assert.equal(held, 3, `the call triggered at a time acknowledged before its runner stopped was applied (the note holds ${held})`)
}) as unknown as Effect.Effect<void, unknown, never>

const run = Effect.gen(function* () {
  const scope = yield* Scope.make()
  const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
  const env = ShemProvider.host(counter).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
    Layer.provide(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(config))), Layer.provide(Logger.layer([])))
  const ctx = (yield* Layer.buildWithScope(env as unknown as Layer.Layer<never>, scope)) as Context.Context<never>
  yield* check("ADV123-C1 submit to a busy actor, attached at once, many in a row and fanned out, ends each once", Effect.gen(function* () {
    const lines = yield* (Effect.provide(c1, ctx) as unknown as Effect.Effect<Array<string>, unknown>)
    const wrong = C1_EXPECTED.flatMap((e, i) => lines[i] === e ? [] : [`${lines[i]}, not ${e}`])
    if (wrong.length > 0) return yield* Effect.fail(wrong.join("\n"))
  }))
  yield* Scope.close(scope, Exit.void)
  yield* check("ADV123-C2 a triggered request a triggered actor sent arrives after its runner stops, the sender never used again", c2a)
  yield* check("ADV123-C3 a call triggered at a time acknowledged right before its runner stops is applied", c3)
  yield* check("ADV123-C2 a receipt ends after its actor's runner stops right after the invocation's turn is saved", c2b)
})
await Effect.runPromise(run)
process.exit(failed ? 1 : 0)
