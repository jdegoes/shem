/**
 * Adversarial checks, pass 126, on Effect Cluster: decision 318's `retrying` with a send the message storage refuses
 * for as long as its runner lives. The runner then stops, the storage takes writes again, and a new runner hosts the
 * types over the same storage: the send must still arrive (G1: the turn that made it was acknowledged; G2: at least
 * once), once. Prints `ok - <name>` or `not ok - <name>` per check; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Context, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Fn, ShemProvider, Timer, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "120 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

const Note = Actor.define("adv126cnote", { make: { r: Schema.String }, methods: { note: { argument: { n: Schema.Number } }, get: { result: Schema.Number }, count: { result: Schema.Number } } })
const note = Actor.implement(Note)({
  state: Schema.Struct({ sum: Schema.Number, count: Schema.Number }), 
  methods: {
    note: ({ state, argument }) => ({ state: { sum: state.sum + argument.n, count: state.count + 1 } }),
    get: ({ state, succeed }) => [succeed(state.sum)],
    count: ({ state, succeed }) => [succeed(state.count)]
  },
  on: { start: () => ({ state: { sum: 0, count: 0 } }) }
})
const Quick = Fn.define("adv126c.quick", { result: Schema.Number })
const quick = Fn.implement(Quick)(() => Effect.succeed(5))
const Poker = Actor.define("adv126cpoker", { make: { r: Schema.String }, methods: { poke: { argument: { n: Schema.Number } }, nap: { argument: { n: Schema.Number } }, fn: {} } })
const poker = Actor.implement(Poker)({
  calls: { note: Call.one(Note.methods.note) },
  methods: {
    poke: ({ argument, request, trigger }) => [trigger.note({ n: argument.n }, Actor.idFor(Note)({ r: "n" }))],
    // (a timer to itself, then the note: the timer's persisted copy is the refused send)
    nap: Method.implement(Poker.methods.nap)({
      state: Schema.Number, 
      calls: { t: Call.one(Timer.Sleep), note: Call.one(Note.methods.note) },
      on: { start: ({ argument, request }) => ({ state: argument.n, do: [request.t({ millis: 200 })] }), response: { t: ({ state, request, succeed, trigger }) => [trigger.note({ n: state }, Actor.idFor(Note)({ r: "n" })), succeed()] } }
    }),
    // (a function call, then the note: the call's `Run` is the refused send)
    fn: Method.implement(Poker.methods.fn)({
      calls: { q: Call.one(Quick), note: Call.one(Note.methods.note) },
      on: { start: ({ request }) => [request.q(undefined)], response: { q: ({ response, request, succeed, trigger }) => [trigger.note({ n: Exit.isSuccess(response) ? response.value + 2 : -100 }, Actor.idFor(Note)({ r: "n" })), succeed()] } }
    })
  }
})

// runners over one memory store and one message storage, which refuses the requests `refuse.when` picks while `refuse.on`
const shared = Effect.gen(function* () {
  const storeScope = yield* Scope.make()
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(ShardingConfig.layer())) as unknown as Layer.Layer<never>, storeScope)
  const messages = Context.get(base as any, MessageStorage.MessageStorage as any) as any
  const saveRequest = messages.saveRequest
  const refuse: { on: boolean; when: (text: string, entityType: string, tag: string) => boolean; hits: number } = { on: false, when: () => false, hits: 0 }
  messages.saveRequest = (...a: Array<any>) => {
    const text = (() => { try { return JSON.stringify(a[0], (_k, v) => typeof v === "bigint" ? String(v) : v) } catch { return "" } })()
    if (refuse.on && refuse.when(text, String(a[0]?.envelope?.address?.entityType ?? ""), String(a[0]?.envelope?.tag ?? ""))) { refuse.hits++; return Effect.fail(new Error("the message storage refused the save")) }
    return saveRequest.apply(messages, a)
  }
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)))
  const build = (scope: Scope.Scope) => Layer.buildWithScope(ShemProvider.host(note, poker).pipe(Layer.provide(quick), Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
    Layer.provide(Layer.succeedContext(base as any)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope)
  const closeDetached = (s: Scope.Closeable) => Effect.flatMap(Effect.forkDetach(Scope.close(s, Exit.void)), (f) => Effect.flatMap(Effect.timeoutOption(Fiber.await(f), "5 seconds"),
    (o) => o._tag === "None" ? Effect.die(new Error("a runner's scope did not finish closing in 5 s: the next runner would overlap it")) : Effect.void))
  return { build, closeDetached, storeScope, refuse }
})
const inside = <X>(ctx: Context.Context<never>, e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>

type How = "trigger" | "timer" | "function" | "wake"
const scenario = (how: How) => Effect.gen(function* () {
  const { build, closeDetached, storeScope, refuse } = yield* shared
  let scope = yield* Scope.make()
  let ctx = yield* build(scope)
  yield* inside(ctx, Actor.client(Note)({ r: "n" }).get())
  refuse.when = how === "trigger" ? (_t, e) => e === "Shem/adv126cnote"
    : how === "timer" ? (_t, _e, tag) => tag === "DeliverLater"
    : how === "function" ? (_t, _e, tag) => tag === "Run"
    : (_t, e, tag) => e === "Shem/adv126cnote" || tag === "Wake"
  refuse.on = true
  const p = Actor.client(Poker)({ r: "p" })
  yield* inside(ctx, how === "timer" ? p.nap.trigger({ n: 7 }) : how === "function" ? p.fn.trigger() : p.poke.trigger({ n: 7 }))
  // (refused, retried, for a while: then the runner stops)
  yield* Effect.sleep("1500 millis")
  yield* closeDetached(scope)
  assert.ok(refuse.hits > 1, `the control: the send was refused, and retried (${refuse.hits})`)
  if (how === "wake") {
    // (a second runner, whose wake of the poker is refused for as long as it lives, then stops too)
    refuse.hits = 0
    scope = yield* Scope.make()
    ctx = yield* build(scope)
    yield* Effect.sleep("1500 millis")
    yield* closeDetached(scope)
    assert.ok(refuse.hits > 1, `the control: the wake was refused, and retried (${refuse.hits})`)
  }
  refuse.on = false
  scope = yield* Scope.make()
  ctx = yield* build(scope)
  let held = -1
  for (let i = 0; i < 40 && held !== 7; i++) {
    yield* Effect.sleep("300 millis")
    held = yield* inside(ctx, Actor.client(Note)({ r: "n" }).get())
  }
  yield* Effect.sleep("1000 millis")
  const count = yield* inside(ctx, Actor.client(Note)({ r: "n" }).count())
  yield* closeDetached(scope)
  yield* closeDetached(storeScope)
  assert.equal(held, 7, `the ${how} send refused while its runner lived arrived after another runner hosted the types (${held})`)
  assert.equal(count, 1, `once (${count})`)
}) as unknown as Effect.Effect<void, unknown, never>

const run = Effect.gen(function* () {
  yield* check("ADV126-C1 a triggered request refused while its runner lived arrives, once, through the next runner", scenario("trigger"))
  yield* check("ADV126-C1 a timer whose persisted copy was refused while its runner lived fires, once, through the next runner", scenario("timer"))
  yield* check("ADV126-C1 a function call whose Run was refused while its runner lived runs, once, through the next runner", scenario("function"))
  yield* check("ADV126-C1 an outbox whose wake was refused while a second runner lived is sent, once, through a third", scenario("wake"))
})
await Effect.runPromise(run)
process.exit(failed ? 1 : 0)
