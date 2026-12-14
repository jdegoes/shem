/**
 * Adversarial checks, pass 125, on Effect Cluster. Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Context, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Fn, ShemProvider, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "120 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

const Note = Actor.define("adv125cnote", { make: { r: Schema.String }, methods: { note: { argument: { n: Schema.Number } }, get: { result: Schema.Number } } })
const note = Actor.implement(Note)({
  state: Schema.Number, methods: { note: ({ state, argument }) => ({ state: state + argument.n }), get: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 0 }) }
})
const Poker = Actor.define("adv125cpoker", { make: { r: Schema.String }, methods: { poke: { argument: { n: Schema.Number } }, ask: { result: Schema.Number } } })
const poker = Actor.implement(Poker)({
  calls: { note: Call.one(Note.methods.note) },
  methods: {
    poke: ({ argument, request, trigger }) => [trigger.note({ n: argument.n }, Actor.idFor(Note)({ r: "n" }))],
    ask: Method.implement(Poker.methods.ask)({
      calls: { g: Call.one(Note.methods.get) },
      on: { start: ({ request }) => [request.g(undefined, Actor.idFor(Note)({ r: "n" }))], response: { g: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] } }
    })
  }
})

const Quick = Fn.define("adv125c.quick", { result: Schema.Number })
const quick = Fn.implement(Quick)(() => Effect.succeed(5))
const Asker = Actor.define("adv125casker", { make: { r: Schema.String }, methods: { ask: { result: Schema.Number } } })
const asker = Actor.implement(Asker)({
  methods: {
    ask: Method.implement(Asker.methods.ask)({
      calls: { q: Call.one(Quick) },
      on: { start: ({ request }) => [request.q(undefined)], response: { q: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] } }
    })
  }
})

// one runner over a memory store and a message storage that refuses the next request saved for the note's entity
const runnerWith = Effect.gen(function* () {
  const storeScope = yield* Scope.make()
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(ShardingConfig.layer())) as unknown as Layer.Layer<never>, storeScope)
  const messages = Context.get(base as any, MessageStorage.MessageStorage as any) as any
  const saveRequest = messages.saveRequest
  // (`refuse.next`: how many of the next requests saved for the note's entity (or those `refuse.when` picks) are refused)
  // (`refuse.slow`: every save takes 300 ms, so a stop cuts a turn's sends off)
  const refuse: { next: number; when?: (text: string) => boolean; slow?: boolean } = { next: 0 }
  messages.saveRequest = (...a: Array<any>) => {
    const text = (() => { try { return JSON.stringify(a[0], (_k, v) => typeof v === "bigint" ? String(v) : v) } catch { return "" } })()
    const picked = refuse.when ? refuse.when(text) : String(a[0]?.envelope?.address?.entityType ?? "") === "Shem/adv125cnote"
    if (refuse.next > 0 && picked) { refuse.next--; return Effect.fail(new Error("the message storage refused the save")) }
    return refuse.slow ? Effect.andThen(Effect.sleep("300 millis"), saveRequest.apply(messages, a)) : saveRequest.apply(messages, a)
  }
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)))
  const build = (scope: Scope.Scope) => Layer.buildWithScope(ShemProvider.host(note, poker, asker).pipe(Layer.provide(quick), Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
    Layer.provide(Layer.succeedContext(base as any)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope)
  const closeDetached = (s: Scope.Closeable) => Effect.flatMap(Effect.forkDetach(Scope.close(s, Exit.void)), (f) => Effect.flatMap(Effect.timeoutOption(Fiber.await(f), "5 seconds"),
    (o) => o._tag === "None" ? Effect.die(new Error("a runner's scope did not finish closing in 5 s: the next runner would overlap it")) : Effect.void))
  return { build, closeDetached, storeScope, refuse }
})
const inside = <X>(ctx: Context.Context<never>, e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>

// ---------------------------------------------------------------- ADV125-C1
// An actor's turn sends a triggered request; the message storage refuses its save once (a refused write counts,
// decision 298; refused saves of an operation's own send, decision 317). The send stays in the actor's outbox, but a
// live actor sent its outbox again only when restored: on the same runner the request never arrived (G2: "Each message
// is applied at least once").
const c1 = (how: "trigger" | "call" | "outside" | "function") => Effect.gen(function* () {
  const { build, closeDetached, storeScope, refuse } = yield* runnerWith
  const scope = yield* Scope.make()
  const ctx = yield* build(scope)
  // (the note exists first)
  yield* inside(ctx, Actor.client(Note)({ r: "n" }).get())
  refuse.next = 1
  let held = -1
  if (how === "trigger") {
    yield* inside(ctx, Actor.client(Poker)({ r: "p" }).poke.trigger({ n: 7 }))
    for (let i = 0; i < 30 && held !== 7; i++) {
      yield* Effect.sleep("300 millis")
      held = yield* inside(ctx, Actor.client(Note)({ r: "n" }).get())
    }
  } else if (how === "outside") {
    const got = yield* Effect.exit(Effect.timeout(inside(ctx, Actor.client(Note)({ r: "n" }).get()), "10 seconds"))
    held = Exit.isSuccess(got) ? got.value + 7 : -1
  } else if (how === "function") {
    // (the refused save is the function's end, to the asker)
    refuse.when = (text) => text.includes(`"tag":"Deliver"`) && text.includes(`"payload":{"id":"adv125casker/`)
    const got = yield* Effect.exit(Effect.timeout(inside(ctx, Actor.client(Asker)({ r: "a" }).ask()), "10 seconds"))
    held = Exit.isSuccess(got) ? got.value + 2 : -1
  } else {
    const got = yield* Effect.exit(Effect.timeout(inside(ctx, Actor.client(Poker)({ r: "p" }).ask()), "10 seconds"))
    held = Exit.isSuccess(got) ? got.value + 7 : -1
  }
  yield* closeDetached(scope)
  yield* closeDetached(storeScope)
  assert.equal(held, 7, `the ${how} send whose save was refused once arrived (${held})`)
}) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV125-C2
// Decision 316: hosting a type wakes each stored actor whose outbox holds sends. The wake is itself a persisted message:
// its save refused once, the wake was dropped (`Effect.ignore`), and the outbox a stop had cut off was never sent (G1:
// the turn was acknowledged; G2).
const c2 = Effect.gen(function* () {
  const { build, closeDetached, storeScope, refuse } = yield* runnerWith
  refuse.slow = true
  let scope = yield* Scope.make()
  let ctx = yield* build(scope)
  yield* inside(ctx, Actor.client(Poker)({ r: "p" }).poke.trigger({ n: 7 }))
  yield* closeDetached(scope)
  refuse.slow = false
  refuse.when = (text) => text.includes(`"tag":"Wake"`)
  refuse.next = 1
  scope = yield* Scope.make()
  ctx = yield* build(scope)
  let held = -1
  for (let i = 0; i < 20 && held !== 7; i++) {
    yield* Effect.sleep("300 millis")
    held = yield* inside(ctx, Actor.client(Note)({ r: "n" }).get())
  }
  yield* closeDetached(scope)
  yield* closeDetached(storeScope)
  assert.equal(refuse.next, 0, "a wake's save was refused")
  assert.equal(held, 7, `the outbox whose wake's save was refused once was sent (the note holds ${held})`)
}) as unknown as Effect.Effect<void, unknown, never>

const run = Effect.gen(function* () {
  yield* check("ADV125-C1 a triggered request whose save the message storage refuses once still arrives", c1("trigger"))
  yield* check("ADV125-C1 an actor's call whose save the message storage refuses once still answers", c1("call"))
  yield* check("ADV125-C1 a call from Effect code whose save the message storage refuses once still answers", c1("outside"))
  yield* check("ADV125-C1 a function call whose end's save the message storage refuses once still answers", c1("function"))
  yield* check("ADV125-C2 an outbox whose wake's save the message storage refuses once is still sent", c2)
})
await Effect.runPromise(run)
process.exit(failed ? 1 : 0)
