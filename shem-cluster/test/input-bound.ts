/**
 * What a callee holds of its senders' input is bounded on Effect Cluster as on memory and SQLite (ticket 111, decision
 * 794, `shem/internal/bounds.ts`): a caller in Effect code takes its next element from its input only while the actor
 * holds fewer than `HELD_INPUT_ELEMENTS` (10,000) of what it sent unapplied, and `HELD_INPUT_CHARS` (8,000,000)
 * characters of their JSON. An element is applied once a turn of the actor handling it is saved. The same check as
 * code/shem/test/input-bound.ts makes on SQLite, by characters (elements of 500,000 characters: 16 fill a stream), as
 * every message here is persisted:
 *
 * - IBC1: a caller in Effect code to an actor echoing each element, the caller reading only the first: the actor's
 *   turns wait for room for the caller's output once it holds 8,000,000 characters, its input waits behind them, and
 *   the caller takes no more once that input fills too (33 or 34 taken: the output and input bounds, the first read
 *   and one in hand). Then, read, every element comes back, in order. Before ticket 111 the caller sent each element
 *   as it came: its input was unbounded.
 * - IBC2: through an actor relaying to an actor (the relay's request of the echo, the relay's caller reading only the
 *   first): every stream between them holds at most the bound unapplied, both ways, so the caller takes 65 or 66 (four
 *   streams' bounds, the first read and one in hand). Before, the relay sent the echo each element as it came, and
 *   the echo answered the relay each as it came.
 * - IBC3: an actor feeding a function run (`ShemFn`) that takes one element and then holds back: the run's input fills
 *   (an element is applied once the run takes it), then the actor's, so the caller takes 33 or 34. Before, the actor
 *   sent the run each element as it came, kept in the store for it unbounded.
 * - IBC4: a function run (`ShemFn`) streaming to the actor that called it, whose turns wait (its own caller reads only
 *   the first): the run waits once the actor holds 8,000,000 characters of its output unapplied, so it makes 33 or 34
 *   (its caller's output, the actor's, the first read and the one in hand). Before, it answered every element as it
 *   made it. (On memory and SQLite a run's element to an actor already waits until the actor applies it.)
 *
 * A handshake, not a time: the caller waits once the provider says it does (`testing.inwait`: it asked its call's entity
 * to wake it, having sent all it took but the one in hand).
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Context, Deferred, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import type { Pull } from "effect"
import * as Ch from "effect/Channel"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Call, Fn, Method, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<string, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "120 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

const Echo = Actor.define("ibechoc", { make: { name: Schema.String }, methods: { echo: { receives: Schema.String, emits: Schema.String, result: Schema.Number } } })
const echo = Actor.implement(Echo)({
  methods: { echo: Method.implement(Echo.methods.echo)({ on: { received: ({ element, emit }) => [emit(element)] } }) }
})

/** Relays what it receives to an echo (its own, by `name`), and the echo's output to its caller. */
const Relay = Actor.define("ibrelayc", { methods: { relay: { argument: Schema.String, receives: Schema.String, emits: Schema.String, result: Schema.Number } } })
const relay = Actor.implement(Relay)({
  methods: {
    relay: Method.implement(Relay.methods.relay)({
      calls: { e: Call.one(Echo.methods.echo) },
      on: {
        start: ({ argument, request }) => [request.e(undefined, Actor.idFor(Echo)({ name: argument }))],
        received: ({ element, calls, send }) => calls.e ? [send(calls.e, element)] : [],
        emitted: { e: ({ element, emit }) => [emit(element)] }
      }
    })
  }
})

/** A function run that takes one element and answers it, then takes nothing more until `gate` opens, then echoes. */
const gate = { open: Deferred.makeUnsafe<void>(), took: 0 }
const Take = Fn.define("ibtakec", { receives: Schema.String, emits: Schema.String, result: Schema.Number })
const take = Fn.implement(Take)(() => Ch.fromTransform((upstream: Pull.Pull<string, unknown, unknown>) => Effect.sync(() =>
  Effect.suspend(() => { const first = gate.took === 0; return Effect.tap(first ? upstream : Effect.andThen(Deferred.await(gate.open), upstream), () => Effect.sync(() => { gate.took++ })) }))) as never)
/** Feeds what it receives to a run of `ibtakec`, and the run's output to its caller. */
const Feeder = Actor.define("ibfeederc", { make: { name: Schema.String }, methods: { feed: { receives: Schema.String, emits: Schema.String, result: Schema.Number } } })
const feeder = Actor.implement(Feeder)({
  methods: {
    feed: Method.implement(Feeder.methods.feed)({
      calls: { f: Call.one(Take) },
      on: {
        start: ({ request }) => [request.f(undefined)],
        received: ({ element, calls, send }) => calls.f ? [send(calls.f, element)] : [],
        emitted: { f: ({ element, emit }) => [emit(element)] }
      }
    })
  }
})

/** A function that streams elements of `size` characters for ever, counting them. */
const made = { n: 0 }
const Gen = Fn.define("ibgenc", { emits: Schema.String, result: Schema.Number })
const gen = Fn.implement(Gen)(() => Ch.fromPull(Effect.succeed(Effect.sync(() => item(made.n++, size)) as Pull.Pull<string, never, void>)) as never)
/** Passes a run of `ibgenc`'s output on to its caller. */
const Pass = Actor.define("ibpassc", { make: { name: Schema.String }, methods: { pass: { emits: Schema.String, result: Schema.Number } } })
const pass = Actor.implement(Pass)({
  methods: {
    pass: Method.implement(Pass.methods.pass)({
      calls: { g: Call.one(Gen) },
      on: {
        start: ({ request }) => [request.g(undefined)],
        emitted: { g: ({ element, emit }) => [emit(element)] }
      }
    })
  }
})

const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
const platform = () => ShemCluster.provider.pipe(Layer.provide(runner), Layer.provide(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory)), Layer.provide(config))
const actors = () => Layer.mergeAll(ShemProvider.host(echo, relay), ShemProvider.host(feeder).pipe(Layer.provide(take)), ShemProvider.register(Take).pipe(Layer.provide(take)),
  ShemProvider.host(pass).pipe(Layer.provide(gen)), ShemProvider.register(Gen).pipe(Layer.provide(gen)))
  .pipe(Layer.provideMerge(platform()), Layer.provide(Logger.layer([])))

type Testing = { readonly inwait: Map<string, number> }
/** A check on a provider of its own (`testing`: its internals). */
const onActors = (body: (testing: Testing) => Effect.Effect<string, unknown, ShemProvider.ShemProvider>) =>
  Effect.scoped(Effect.flatMap(Layer.build(actors()), (ctx) => {
    const internals = (Context.get(ctx as Context.Context<any>, ShemProvider.ShemProvider as any) as unknown as Record<symbol, { testing: Testing }>)[Symbol.for("shem/internal/system")]!
    return Effect.provide(body(internals.testing), ctx)
  }))

/** The elements a stream carries: `i` in six digits, padded with `x` so its JSON is `size` characters. */
const item = (i: number, size: number) => String(i).padStart(6, "0") + "x".repeat(Math.max(0, size - 8))
const indexOf = (v: string) => Number(v.slice(0, 6))
/** A call fed from a counter, opened in `scope`: its output's next element's index (`next`), and how many it took
 *  (`pulled`). A call starts with its first read: that one is made at once, in the background. */
const fed = (call: unknown, scope: Scope.Scope, size: number) => Effect.gen(function* () {
  const counter = { pulled: 0 }
  const input = Effect.sync(() => item(counter.pulled++, size)) as Pull.Pull<string, never, void>
  const pull0 = (yield* Ch.toTransform(call as import("effect").Channel.Channel<string, unknown, number, string, never, void>)(input as never, scope)) as Effect.Effect<string, unknown>
  const pull = Effect.map(pull0, indexOf)
  const first = yield* Effect.forkIn(pull, scope)
  let joined = false
  const next = Effect.suspend(() => { if (joined) return pull; joined = true; return Fiber.join(first) })
  return { counter, next }
})
/** The caller waits for room (the provider says so, having sent all it took but the one in hand): what it took, checked
 *  to be within [`at`, `most`]. */
const waitsAt = (testing: Testing, counter: { readonly pulled: number }, at: number, most: number) => Effect.gen(function* () {
  for (;;) {
    assert.ok(counter.pulled <= most, `the caller took ${counter.pulled} elements from its input, past the ${most} the bounds leave it`)
    const sent = [...testing.inwait.values()][0]
    if (sent !== undefined && sent === counter.pulled - 1) break
    yield* Effect.promise(() => new Promise((r) => setImmediate(r)))
  }
  assert.ok(counter.pulled >= at, `the caller waited at ${counter.pulled} elements, short of the ${at} the bounds let it send`)
  return counter.pulled
})
const inOrder = (next: Effect.Effect<number, unknown>, from: number, n: number) => Effect.gen(function* () {
  for (let i = from; i < from + n; i++) { const v = yield* next; if (v !== i) assert.fail(`element ${i - from} of the output is ${v}, not ${i}`) }
})

const size = 500_000, fill = 16, after = 100
const ibc1 = onActors((testing) => Effect.scoped(Effect.gen(function* () {
  const { counter, next } = yield* fed(Actor.client(Echo)({ name: "c1" }).echo(), yield* Effect.scope, size)
  const took = yield* waitsAt(testing, counter, 2 * fill + 1, 2 * fill + 2)
  yield* inOrder(next, 0, after)
  return `took ${took} unread; then ${after} in order`
})))

const ibc2 = onActors((testing) => Effect.scoped(Effect.gen(function* () {
  const { counter, next } = yield* fed(Actor.client(Relay)().relay("c2"), yield* Effect.scope, size)
  const took = yield* waitsAt(testing, counter, 4 * fill + 1, 4 * fill + 2)
  yield* inOrder(next, 0, after)
  return `took ${took} unread; then ${after} in order`
})))

const ibc3 = onActors((testing) => Effect.scoped(Effect.gen(function* () {
  gate.open = Deferred.makeUnsafe<void>(); gate.took = 0
  const { counter, next } = yield* fed(Actor.client(Feeder)({ name: "c3" }).feed(), yield* Effect.scope, size)
  // (one taken by the run and read; the run's input full; the actor's input full; one in hand)
  const took = yield* waitsAt(testing, counter, 2 * fill + 1, 2 * fill + 2)
  assert.equal(gate.took, 1, "the run took one element")
  Deferred.doneUnsafe(gate.open, Exit.void)
  yield* inOrder(next, 0, after)
  return `took ${took} with the run holding back; then ${after} in order`
})))

const ibc4 = onActors((testing) => Effect.scoped(Effect.gen(function* () {
  made.n = 0
  const pull = (yield* Ch.toTransform(Actor.client(Pass)({ name: "c4" }).pass() as never as import("effect").Channel.Channel<string, unknown, number>)(Effect.never as never, yield* Effect.scope)) as Effect.Effect<string, unknown>
  const first = yield* Effect.forkScoped(pull)
  for (;;) {
    assert.ok(made.n <= 2 * fill + 2, `the run made ${made.n} elements, past the ${2 * fill + 2} the bounds leave it`)
    const sent = [...testing.inwait].find(([k]) => k.startsWith("fn:"))?.[1]
    if (sent !== undefined && sent === made.n - 1) break
    yield* Effect.promise(() => new Promise((r) => setImmediate(r)))
  }
  const took = made.n
  assert.ok(took >= 2 * fill + 1, `the run waited at ${took}, short of the ${2 * fill + 1} the bounds let it make`)
  const v0 = indexOf(yield* Fiber.join(first))
  assert.equal(v0, 0)
  for (let i = 1; i < after; i++) { const v = indexOf(yield* pull); if (v !== i) assert.fail(`element ${i} of the output is ${v}`) }
  return `made ${took} unread; then ${after} in order`
})))

await Effect.runPromise(Effect.gen(function* () {
  yield* check("IBC1 Cluster: a caller in Effect code sending to an actor whose turns wait takes no more once the actor holds 8,000,000 characters of its input", ibc1)
  yield* check("IBC2 Cluster: through an actor relaying to an actor, every stream holds at most 8,000,000 characters unapplied, both ways", ibc2)
  yield* check("IBC3 Cluster: an actor feeding a function run that does not take waits once the run holds 8,000,000 characters of its input", ibc3)
  yield* check("IBC4 Cluster: a function run streaming to an actor whose turns wait waits once the actor holds 8,000,000 characters of its output", ibc4)
}))
process.exit(failed ? 1 : 0)
