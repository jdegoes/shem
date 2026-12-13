/**
 * What a caller holds unread is bounded on Effect Cluster as on every provider (`shem/internal/bounds.ts`): at most
 * 10,000 elements and 8,000,000 characters of JSON. The same checks as code/shem/test/held-bound.ts makes on memory
 * and SQLite:
 *
 * - an actor's turn that would leave its caller from Effect code holding more is not applied: it waits, kept with the
 *   actor's snapshot, until the caller reads (the actor's other messages go on); a whole turn, or one element, is
 *   admitted where nothing is held; a caller that goes away releases the actor at once. Before, the call's `ShemCall`
 *   record kept every element, and every turn was applied at once: HB-C3 to HB-C6 failed;
 * - a function called through the provider (`ShemProvider.remote`) runs ahead of its caller until the caller holds
 *   10,000 elements, then waits for it to read; one whose caller goes away is interrupted. Before, the run went only as
 *   its caller read, so HB-C1 waited for a 10,002nd element that never came.
 *
 * Handshakes, not times: a turn waits once the provider says the actor keeps a wire waiting for room (`testing.parked`),
 * and is applied once the tally its turns add to says so.
 *
 * Prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Context, Deferred, Effect, Exit, Layer, Logger, Queue, Schema, Scope } from "effect"
import type { Pull } from "effect"
import * as Ch from "effect/Channel"
import { MessageStorage, RunnerHealth, Runners, RunnerStorage, Sharding, ShardingConfig } from "effect/cluster"
import { Actor, Call, Fn, Method, ShemProvider } from "shem"
import * as ShemCluster from "../src/shem-cluster.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(body, "90 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

/** A streaming function that never ends: how many elements it has produced, and a promise for a count. */
const made = { n: 0, at: new Map<number, Deferred.Deferred<void>>(), interrupted: 0 }
const reached = (n: number) => { let d = made.at.get(n); if (d === undefined) { d = Deferred.makeUnsafe<void>(); made.at.set(n, d); if (made.n >= n) Deferred.doneUnsafe(d, Exit.void) } return d }
const Gen = Fn.define("hbgencluster", { emits: Schema.Number })
const gen = Fn.implement(Gen)(() => Ch.onExit(Ch.fromPull(Effect.succeed(Effect.sync(() => {
  const i = made.n++
  const d = made.at.get(made.n)
  if (d !== undefined) Deferred.doneUnsafe(d, Exit.void)
  return i
}) as Pull.Pull<number, never, void>)), (exit) => Effect.sync(() => { if (Exit.isFailure(exit)) made.interrupted++ })))

/** How many elements the pours have answered, by name. */
const Tally = Actor.define("hbtallyc", { make: { name: Schema.String }, methods: { add: { argument: { by: Schema.Number } }, total: { result: Schema.Number } } })
const tally = Actor.implement(Tally)({
  state: Schema.Number,
  on: { start: () => ({ state: 0 }) },
  methods: { add: ({ state, argument }) => ({ state: state + argument.by }), total: ({ state, succeed }) => [succeed(state)] }
})
const fill = (size: number) => "x".repeat(size)
/** `pour`: `first` elements of `size` characters at its start, then, for each `{ count, size }` it receives, `count`
 *  more; each turn adds what it answered to the tally named `name`. `ping`: answers at once. */
const Tap = Actor.define("hbtapc", { methods: {
  pour: { argument: { name: Schema.String, first: Schema.Number, size: Schema.Number }, receives: Schema.Struct({ count: Schema.Number, size: Schema.Number }), emits: Schema.String, result: Schema.Number },
  ping: { result: Schema.String } } })
const tap = Actor.implement(Tap)({
  methods: {
    pour: Method.implement(Tap.methods.pour)({
      calls: { add: Call.one(Tally.methods.add) },
      on: {
        start: ({ argument, trigger, emit }) => [...Array.from({ length: argument.first }, () => emit(fill(argument.size))),
          trigger.add({ by: argument.first }, Actor.idFor(Tally)({ name: argument.name }))],
        received: ({ argument, element, trigger, emit }) =>
          [...Array.from({ length: element.count }, () => emit(fill(element.size))), trigger.add({ by: element.count }, Actor.idFor(Tally)({ name: argument.name }))]
      }
    }),
    ping: ({ succeed }) => [succeed("pong")]
  }
})

const config = ShardingConfig.layer({ entityMessagePollInterval: "200 millis" } as never)
const runner = Sharding.layer.pipe(Layer.provideMerge(Runners.layerNoop), Layer.provide(RunnerHealth.layerNoop), Layer.provide(config))
const platform = () => ShemCluster.provider.pipe(Layer.provide(runner), Layer.provide(Layer.mergeAll(ShemProvider.memoryStore, MessageStorage.layerMemory, RunnerStorage.layerMemory)), Layer.provide(config))
const client = ShemProvider.remote({ functions: [Gen] }).pipe(Layer.provide(ShemProvider.register(Gen).pipe(Layer.provide(gen), Layer.provideMerge(platform()))), Layer.provide(Logger.layer([])))
const actors = () => ShemProvider.host(tap, tally).pipe(Layer.provideMerge(platform()), Layer.provide(Logger.layer([])))

/** The run has had every chance to go on (its fiber and the event loop run), and has produced exactly `n`. */
const settled = (n: number) => Effect.gen(function* () {
  for (let i = 0; i < 20; i++) { yield* Effect.yieldNow; yield* Effect.promise(() => new Promise((r) => setImmediate(r))) }
  assert.equal(made.n, n, `the run produced ${made.n}, not ${n}`)
})
const fnOpened = (scope: Scope.Scope) => Effect.gen(function* () {
  made.n = 0; made.at.clear(); made.interrupted = 0
  const pull = yield* Ch.toTransform(Fn.client(Gen)() as never as import("effect").Channel.Channel<number, unknown, void>)(Effect.never as never, scope)
  yield* pull   // (the run starts with the first read)
  return pull
})

type Testing = { readonly parked: Map<string, number> }
/** The actor checks, each on a provider of its own (`testing`: its internals). */
const onActors = (body: (testing: Testing) => Effect.Effect<void, unknown, ShemProvider.ShemProvider>) =>
  Effect.scoped(Effect.flatMap(Layer.build(actors()), (ctx) => {
    const internals = (Context.get(ctx as Context.Context<any>, ShemProvider.ShemProvider as any) as unknown as Record<symbol, { testing: Testing }>)[Symbol.for("shem/internal/system")]!
    return Effect.provide(body(internals.testing), ctx)
  }))
const total = (name: string) => Actor.client(Tally)({ name }).total() as Effect.Effect<number, never, ShemProvider.ShemProvider>
const ping = Actor.client(Tap)().ping() as Effect.Effect<string, never, ShemProvider.ShemProvider>
/** The tally named `name` reaches `n` (the turns that add to it applied). */
const applied = (name: string, n: number) => Effect.gen(function* () {
  for (;;) { const t = yield* total(name); if (t === n) return; assert.ok(t < n, `${t} answered, past ${n}`); yield* Effect.yieldNow }
})
const parkedOf = (testing: Testing) => [...(testing.parked ?? [])].filter(([k]) => k.startsWith("hbtapc/")).reduce((a, [, n]) => a + n, 0)
/** A wire of the tap waits for room (none applied meanwhile: the tally stays at `n`). */
const waits = (testing: Testing, name: string, n: number) => Effect.gen(function* () {
  while (parkedOf(testing) === 0) yield* Effect.promise(() => new Promise((r) => setImmediate(r)))
  assert.equal(yield* total(name), n, "applied while it should wait")
})
/** A pour opened in `scope` (it starts with its first read). */
const opened = (name: string, first: number, size: number, scope: Scope.Scope) => Effect.gen(function* () {
  const input = yield* Queue.unbounded<{ count: number; size: number }>()
  const call = Actor.client(Tap)().pour({ name, first, size }) as never as import("effect").Channel.Channel<string, unknown, number, { count: number; size: number }>
  const pull = yield* Ch.toTransform(call)(Queue.take(input) as never, scope)
  return {
    read: (n = 1) => Effect.gen(function* () { for (let i = 0; i < n; i++) yield* pull }),
    send: (count: number, size: number) => Queue.offer(input, { count, size })
  }
})

const bound = (testing: Testing) => Effect.scoped(Effect.gen(function* () {
  const s = yield* opened("bound", 10_001, 1, yield* Effect.scope)
  yield* s.read()
  yield* applied("bound", 10_001)
  yield* s.send(1, 1)
  yield* waits(testing, "bound", 10_001)
  assert.equal(yield* ping, "pong", "the actor's other messages go on meanwhile")
  yield* s.read()
  yield* applied("bound", 10_002)
  yield* s.send(2, 1)
  yield* s.read()
  yield* waits(testing, "bound", 10_002)   // (a turn of 2 while its caller holds 9,999)
  yield* s.read()
  yield* applied("bound", 10_004)
}))
const whole = (testing: Testing) => Effect.scoped(Effect.gen(function* () {
  const s = yield* opened("whole", 12_001, 1, yield* Effect.scope)
  yield* s.read()
  yield* applied("whole", 12_001)   // (a turn of 12,001, admitted whole where nothing is held)
  yield* s.send(1, 1)
  yield* s.read(2_000)
  yield* waits(testing, "whole", 12_001)   // (its caller holds 10,000)
  yield* s.read()
  yield* applied("whole", 12_002)
  const big = yield* opened("big", 2, 9_000_000, yield* Effect.scope)
  yield* big.read()
  yield* applied("big", 2)   // (18,000,000 characters, whole)
  yield* big.send(1, 1)
  yield* waits(testing, "big", 2)   // (one element longer than 8,000,000 characters held, alone)
  yield* big.read()
  yield* applied("big", 3)
}))
const chars = (testing: Testing) => Effect.scoped(Effect.gen(function* () {
  const s = yield* opened("chars", 2, 5_000_000, yield* Effect.scope)
  yield* s.read()
  yield* s.send(1, 2_999_990)
  yield* applied("chars", 3)   // (5,000,002 + 2,999,992 characters)
  yield* s.send(1, 7)
  yield* waits(testing, "chars", 3)   // (past 8,000,000 by 3)
  yield* s.read()
  yield* applied("chars", 4)
}))
const away = (testing: Testing) => Effect.gen(function* () {
  yield* Effect.scoped(Effect.gen(function* () {
    const s = yield* opened("away", 10_001, 1, yield* Effect.scope)
    yield* s.read()
    yield* applied("away", 10_001)
    yield* s.send(1, 1)
    yield* waits(testing, "away", 10_001)
  }))
  // (its caller gone, its invocation interrupted: the wire that waited goes on, to an invocation that has ended)
  while (parkedOf(testing) > 0) yield* Effect.promise(() => new Promise((r) => setImmediate(r)))
  assert.equal(yield* ping, "pong")
  assert.equal(yield* total("away"), 10_001, "the wire that waited is not applied to the ended invocation")
  yield* Effect.scoped(Effect.gen(function* () {
    const s = yield* opened("after", 3, 1, yield* Effect.scope)
    yield* s.read(3)
    yield* s.send(1, 1)
    yield* applied("after", 4)
  }))
})

await Effect.runPromise(Effect.gen(function* () {
  yield* check("HB-C1 a function run called through the Cluster provider runs ahead until its caller holds 10,000, then waits for a read", Effect.scoped(Effect.gen(function* () {
    const pull = yield* fnOpened(yield* Effect.scope)
    yield* Deferred.await(reached(10_002))
    yield* settled(10_002)   // (one read, 10,000 held by its caller, one held by the run)
    yield* pull
    yield* Deferred.await(reached(10_003))
    yield* settled(10_003)
  })).pipe(Effect.provide(client)))
  yield* check("HB-C2 a function run waiting for room is interrupted once its caller goes away", Effect.gen(function* () {
    yield* Effect.scoped(Effect.gen(function* () {
      yield* fnOpened(yield* Effect.scope)
      yield* Deferred.await(reached(10_002))
    }))
    assert.equal(made.interrupted, 1)
  }).pipe(Effect.provide(client)))
  yield* check("HB-C3 an actor's turn waits while its caller holds 10,000 elements unread, other messages go on, and it is applied once the caller reads", onActors(bound))
  yield* check("HB-C4 a whole turn, and a single element, is admitted where nothing is held", onActors(whole))
  yield* check("HB-C5 the 8,000,000-character bound", onActors(chars))
  yield* check("HB-C6 a caller that goes away releases the actor at once", onActors(away))
}))
process.exit(failed ? 1 : 0)
