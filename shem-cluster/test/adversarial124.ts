/**
 * Adversarial checks, pass 124, on Effect Cluster. Prints `ok - <name>` or `not ok - <name>` per check; any failure
 * exits non-zero.
 */
import assert from "node:assert/strict"
import { Context, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Fn, Invocation, ShemProvider, Call, Method } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>, limit = "120 seconds") => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, limit as never))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

const Note = Actor.define("adv124cnote", { make: { r: Schema.String }, methods: { note: { argument: { n: Schema.Number } }, get: { result: Schema.Number } } })
const note = Actor.implement(Note)({
  state: Schema.Number, methods: { note: ({ state, argument }) => ({ state: state + argument.n }), get: ({ state, succeed }) => [succeed(state)] },
  on: { start: () => ({ state: 0 }) }
})
const Poker = Actor.define("adv124cpoker", { make: { r: Schema.String }, methods: { poke: { argument: { n: Schema.Number } } } })
const poker = Actor.implement(Poker)({
  calls: { note: Call.one(Note.methods.note) },
  methods: { poke: ({ argument, request, trigger }) => [trigger.note({ n: argument.n }, Actor.idFor(Note)({ r: "n" }))] }
})
// runners over one memory store and one message storage whose `saveRequest` takes 300 ms (as in ADV123)
const slowRunner = Effect.gen(function* () {
  const storeScope = yield* Scope.make()
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(ShardingConfig.layer())) as unknown as Layer.Layer<never>, storeScope)
  const store = Context.get(base as any, ShemProvider.Store as any) as ShemProvider.Store["Service"]
  const messages = Context.get(base as any, MessageStorage.MessageStorage as any) as any
  const saveRequest = messages.saveRequest
  // (`refuse.next`: the next request saved for an actor entity is refused)
  const refuse = { next: false }
  messages.saveRequest = (...a: Array<any>) => {
    if (refuse.next && String(a[0]?.envelope?.address?.entityType ?? "").startsWith("Shem/")) { refuse.next = false; return Effect.fail(new Error("the message storage refused the save")) }
    return Effect.andThen(Effect.sleep("300 millis"), saveRequest.apply(messages, a))
  }
  const hook: { afterSave?: (id: string, v: string) => void } = {}
  const watched: ShemProvider.Store["Service"] = { ...store, save: (id, v) => Effect.tap(store.save(id, v), () => Effect.sync(() => { hook.afterSave?.(id, v) })) }
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)))
  const build = (scope: Scope.Scope) => Layer.buildWithScope(ShemProvider.host(note, poker).pipe(Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
    Layer.provide(Layer.succeedContext(Context.add(base as any, ShemProvider.Store as any, watched as never) as any)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope)
  const closeDetached = (s: Scope.Closeable) => Effect.flatMap(Effect.forkDetach(Scope.close(s, Exit.void)), (f) => Effect.flatMap(Effect.timeoutOption(Fiber.await(f), "5 seconds"),
    (o) => o._tag === "None" ? Effect.die(new Error("a runner's scope did not finish closing in 5 s: the next runner would overlap it")) : Effect.void))
  return { hook, build, closeDetached, storeScope, refuse }
})
const inside = <X>(ctx: Context.Context<never>, e: Effect.Effect<X, unknown, any>) => Effect.suspend(() => Effect.provide(e, ctx)) as Effect.Effect<X, unknown>

// ---------------------------------------------------------------- ADV124-C1
// Decision 316: hosting an actor type wakes each stored actor whose outbox holds sends, under the id
// `wake:<key>:<first out id>`. A runner stopped while the woken actor resends its outbox (the wake's own sends cut off,
// as decision 316's first stop cut off the turn's) leaves the outbox as it was, with the same first id: the next runner's
// wake had the same id, which the message storage drops as a duplicate, so the sends were never sent again (G1, G2).
const c1 = Effect.gen(function* () {
  const { hook, build, closeDetached, storeScope } = yield* slowRunner
  // runner 1: the triggered poker's turn is saved, its triggered request cut off by the stop
  let scope = yield* Scope.make()
  let ctx = yield* build(scope)
  yield* inside(ctx, Actor.client(Poker)({ r: "p" }).poke.trigger({ n: 7 }))
  yield* closeDetached(scope)
  // runner 2: stops the moment the woken poker saves (its wake's resend in flight)
  let stopping: Fiber.Fiber<void> | undefined
  scope = yield* Scope.make()
  const second = scope
  hook.afterSave = (id) => { if (stopping === undefined && id.startsWith("adv124cpoker/")) stopping = Effect.runFork(Scope.close(second, Exit.void)) }
  ctx = yield* build(scope)
  for (let i = 0; i < 150 && stopping === undefined; i++) yield* Effect.sleep("20 millis")
  const woke = stopping !== undefined
  if (stopping) { const o = yield* Effect.timeoutOption(Fiber.await(stopping), "5 seconds"); if (o._tag === "None") return yield* Effect.die(new Error("the stopped runner did not finish closing in 5 s: the next runner would overlap it")) }
  hook.afterSave = undefined
  // runner 3: the note never gets anything but its `get`
  scope = yield* Scope.make()
  ctx = yield* build(scope)
  let held = -1
  for (let i = 0; i < 20 && held !== 7; i++) {
    yield* Effect.sleep("300 millis")
    held = yield* inside(ctx, Actor.client(Note)({ r: "n" }).get())
  }
  yield* closeDetached(scope)
  yield* closeDetached(storeScope)
  assert.ok(woke, "runner 2 woke the poker")
  assert.equal(held, 7, `the note the poker sent arrived after two runners stopped (the note holds ${held})`)
}) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV124-C2
// The README: "A creation, and a trigger due now, from Effect code return once the actor has applied them; a `submit`,
// and a `triggerAt(at)` or trigger due later, return once the invocation is saved in the message storage" (G7), and what
// Shem acknowledged survives (G1). The wait ended when the send's fiber ended, whether or not the send succeeded: an
// operation whose save the message storage refused (as decision 298's refused store write, a G1 bug) answered as if
// kept, and was lost. So did one whose save a stop of its runner cut off (a client used while its Layer closes, which
// the guide asks not to do: noted). Each now answers only once handed over, and is interrupted otherwise.
type Op = "triggerAt" | "trigger" | "submit" | "create"
const racing = (op: Op, fault: "stop" | "refusal") => Effect.gen(function* () {
  const { build, closeDetached, storeScope, refuse } = yield* slowRunner
  let scope = yield* Scope.make()
  let ctx = yield* build(scope)
  const r = `race-${op}`
  let created: Actor.Client<typeof Note> | undefined
  // (the note exists first, so the operation's only save is its own)
  yield* inside(ctx, Actor.client(Note)({ r }).get())
  if (fault === "refusal") refuse.next = true
  const fiber = yield* Effect.forkDetach(inside(ctx, op === "create" ? Effect.map(Actor.create(Note)({ r }), (c) => { created = c }) : Effect.suspend(() => { const c = Actor.client(Note)({ r }); return op === "triggerAt" ? c.note.triggerAt(new Date(Date.now() + 400), { n: 3 }) : op === "trigger" ? c.note.trigger({ n: 3 }) : Effect.asVoid(c.note.submit({ n: 3 })) })))
  if (fault === "stop") { yield* Effect.sleep("100 millis"); yield* closeDetached(scope) }
  const acked = yield* Effect.exit(Effect.timeout(Fiber.join(fiber), "5 seconds"))
  if (fault === "refusal") yield* closeDetached(scope)
  scope = yield* Scope.make()
  ctx = yield* build(scope)
  let held = -1
  for (let i = 0; i < 12 && held !== 3; i++) {
    yield* Effect.sleep("300 millis")
    // (a created actor: its `get` ends with 0 if it exists, interrupted if not)
    if (op === "create") {
      const made = created
      if (made === undefined) break
      const got = yield* Effect.exit(Effect.timeout(inside(ctx, Effect.suspend(() => { const c = Actor.fromId(Note)(Actor.idOf(made)); return Effect.andThen(c.note({ n: 3 }), c.get()) })), "3 seconds"))
      held = Exit.isSuccess(got) ? got.value : -2
    } else held = yield* inside(ctx, Actor.client(Note)({ r }).get())
  }
  yield* closeDetached(scope)
  yield* closeDetached(storeScope)
  console.log(`# ${op}, ${fault}: answered ${Exit.isSuccess(acked) ? "success" : String(acked.cause).split("\n")[0]}, the note holds ${held}`)
  if (Exit.isSuccess(acked)) assert.equal(held, 3, `the ${op} answered before its runner stopped was kept (the note holds ${held})`)
}) as unknown as Effect.Effect<void, unknown, never>

// ---------------------------------------------------------------- ADV124-C3
// A function call's `Run` is answered once its end is handed over (to the calling actor); a stop cutting that send off
// must leave the `Run` unanswered, so the next runner runs the call again (the README: "A call cut off by its runner's
// end runs again, with the same key, where the cluster sends it next").
const Quick = Fn.define("adv124c.quick", { result: Schema.Number })
const quick = Fn.implement(Quick)(() => Effect.succeed(5))
const Asker = Actor.define("adv124casker", { make: { r: Schema.String }, methods: { ask: { result: Schema.Number } } })
const asker = Actor.implement(Asker)({
  methods: {
    ask: Method.implement(Asker.methods.ask)({
      calls: { q: Call.one(Quick) },
      on: { start: ({ request }) => [request.q(undefined)], response: { q: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] } }
    })
  }
})
const c3 = Effect.gen(function* () {
  const storeScope = yield* Scope.make()
  const base = yield* Layer.buildWithScope(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory).pipe(Layer.provide(ShardingConfig.layer())) as unknown as Layer.Layer<never>, storeScope)
  const messages = Context.get(base as any, MessageStorage.MessageStorage as any) as any
  const saveRequest = messages.saveRequest
  // (the stop begins the moment the function's end, to the asker, is being saved; saves take 300 ms)
  const hook: { onEnd?: () => void } = {}
  messages.saveRequest = (...a: Array<any>) => {
    const text = (() => { try { return JSON.stringify(a[0], (_k, v) => typeof v === "bigint" ? String(v) : v) } catch { return "" } })()
    if (process.env.ADV124_TRACE) console.error("# save", text.slice(0, 600))
    if (text.includes(`"tag":"Deliver"`) && text.includes(`"payload":{"id":"adv124casker/`)) hook.onEnd?.()
    return Effect.andThen(Effect.sleep("300 millis"), saveRequest.apply(messages, a))
  }
  const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)))
  const build = (scope: Scope.Scope) => Layer.buildWithScope(ShemProvider.host(asker).pipe(Layer.provide(quick), Layer.provideMerge(ShemCluster.provider), Layer.provide(runner),
    Layer.provide(Layer.succeedContext(base as any)), Layer.provide(Logger.layer([]))) as unknown as Layer.Layer<never>, scope)
  const closeDetached = (s: Scope.Closeable) => Effect.flatMap(Effect.forkDetach(Scope.close(s, Exit.void)), (f) => Effect.flatMap(Effect.timeoutOption(Fiber.await(f), "5 seconds"),
    (o) => o._tag === "None" ? Effect.die(new Error("a runner's scope did not finish closing in 5 s: the next runner would overlap it")) : Effect.void))
  let scope = yield* Scope.make()
  const first = scope
  let stopping: Fiber.Fiber<void> | undefined
  hook.onEnd = () => { if (stopping === undefined) stopping = Effect.runFork(Scope.close(first, Exit.void)) }
  let ctx = yield* build(scope)
  const receipt = yield* inside(ctx, Actor.client(Asker)({ r: "a" }).ask.submit())
  for (let i = 0; i < 150 && stopping === undefined; i++) yield* Effect.sleep("20 millis")
  const stopped = stopping !== undefined
  if (stopping) { const o = yield* Effect.timeoutOption(Fiber.await(stopping), "5 seconds"); if (o._tag === "None") return yield* Effect.die(new Error("the stopped runner did not finish closing in 5 s: the next runner would overlap it")) }
  hook.onEnd = undefined
  scope = yield* Scope.make()
  ctx = yield* build(scope)
  const ended = yield* Effect.exit(Effect.timeout(inside(ctx, Effect.flatMap(Invocation.attach(Asker)(receipt), (call) => call)), "8 seconds"))
  yield* closeDetached(scope)
  yield* closeDetached(storeScope)
  assert.ok(stopped, "the first runner stopped while the function's end was being saved")
  assert.ok(Exit.isSuccess(ended) && ended.value === 5, `the invocation whose function's end was cut off ended with 5 (it ended ${String(Exit.isSuccess(ended) ? ended.value : ended.cause)})`)
}) as unknown as Effect.Effect<void, unknown, never>

const run = Effect.gen(function* () {
  yield* check("ADV124-C1 an outbox whose wake's resend is cut off by a stop is sent by the next runner", c1)
  yield* check("ADV124-C3 a function call whose end is cut off by its runner's stop runs again and answers", c3)
  for (const op of ["triggerAt", "trigger", "submit", "create"] as const) {
    yield* check(`ADV124-C2 a ${op} whose save the message storage refuses answers only if kept`, racing(op, "refusal"))
    yield* check(`ADV124-C2 a ${op} racing its runner's stop answers only if kept`, racing(op, "stop"))
  }
})
await Effect.runPromise(run)
process.exit(failed ? 1 : 0)
