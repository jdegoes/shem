/**
 * What a caller holds unread is bounded on memory and SQLite as on every provider (`internal/bounds.ts`): at most
 * 10,000 elements and 8,000,000 characters of JSON. A producer whose caller holds that much waits until the caller
 * reads: an actor's turn is not applied (the actor's other messages go on), a function run holds its next element.
 * Where the caller holds nothing, a whole turn, or one element, is admitted however large. A caller that goes away
 * releases the producer at once. Before, memory and SQLite held a caller's elements without bound, and a function
 * called through the provider ran only as its caller read.
 *
 * Handshakes, not times: a message reached its actor when the provider's event stream says so (the turn is tried in
 * the same step), and a function run has produced what it should when it says so.
 *
 * Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Deferred, Effect, Exit, Layer, Logger, Queue, Schema, Scope, Stream } from "effect"
import type { Pull } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Method, ShemProvider } from "../src/shem/index.js"
import { tempDir } from "./temp.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), "30 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])

/** How many elements the pours have answered, by name. */
const Tally = Actor.define("hbtally", { make: { name: Schema.String }, methods: { add: { argument: { by: Schema.Number } }, total: { result: Schema.Number } } })
const tally = Actor.implement(Tally)({
  state: Schema.Number,
  on: { start: () => ({ state: 0 }) },
  methods: { add: ({ state, argument }) => ({ state: state + argument.by }), total: ({ state, succeed }) => [succeed(state)] }
})
const fill = (size: number) => "x".repeat(size)
/** `pour`: `first` elements of `size` characters at its start, then, for each `{ count, size }` it receives, `count`
 *  more (0 ends it); each turn adds what it answered to the tally named `name`. `ping`: answers at once. */
const Tap = Actor.define("hbtap", { methods: {
  pour: { argument: { name: Schema.String, first: Schema.Number, size: Schema.Number }, receives: Schema.Struct({ count: Schema.Number, size: Schema.Number }), emits: Schema.String, result: Schema.Number },
  ping: { result: Schema.String } } })
const tap = Actor.implement(Tap)({
  methods: {
    pour: Method.implement(Tap.methods.pour)({
      calls: { add: Call.one(Tally.methods.add) },
      on: {
        start: ({ argument, trigger, emit }) => [...Array.from({ length: argument.first }, () => emit(fill(argument.size))),
          trigger.add({ by: argument.first }, Actor.idFor(Tally)({ name: argument.name }))],
        received: ({ argument, element, trigger, emit, succeed }) => element.count === 0 ? [succeed(0)]
          : [...Array.from({ length: element.count }, () => emit(fill(element.size))), trigger.add({ by: element.count }, Actor.idFor(Tally)({ name: argument.name }))],
      }
    }),
    ping: ({ succeed }) => [succeed("pong")]
  }
})


/** A streaming function that never ends: how many elements it has produced, and a promise for a count. Its first
 *  `firsts` elements are of `first` characters, the rest of `size`. */
const made = { n: 0, at: new Map<number, Deferred.Deferred<void>>(), interrupted: 0 }
const reached = (n: number) => { let d = made.at.get(n); if (d === undefined) { d = Deferred.makeUnsafe<void>(); made.at.set(n, d); if (made.n >= n) Deferred.doneUnsafe(d, Exit.void) } return d }
const Gen = Fn.define("hbgen", { argument: { first: Schema.Number, firsts: Schema.Number, size: Schema.Number }, emits: Schema.String })
const gen = Fn.implement(Gen)(({ first, firsts, size }) => Ch.onExit(Ch.fromPull(Effect.succeed(Effect.sync(() => {
  const i = made.n++
  const d = made.at.get(made.n)
  if (d !== undefined) Deferred.doneUnsafe(d, Exit.void)
  return fill(i < firsts ? first : size)
}) as Pull.Pull<string, never, void>)), (exit) => Effect.sync(() => { if (Exit.isFailure(exit)) made.interrupted++ })))

const server = (store?: Layer.Layer<ShemProvider.Store>) =>
  (store ? ShemProvider.host(tap, tally).pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(store))
    : ShemProvider.host(tap, tally).pipe(Layer.provideMerge(ShemProvider.memory))).pipe(Layer.provide(quiet))

/** A pour opened in `scope` (it starts with its first read): its next elements (`read`), and what it is sent (`send`,
 *  which returns once the element has reached the actor, as the provider's event stream says: its turn is tried in
 *  that same step). */
const opened = (name: string, first: number, size: number, scope: Scope.Scope) => Effect.gen(function* () {
  const input = yield* Queue.unbounded<{ count: number; size: number }>()
  const events = yield* Queue.unbounded<string>()
  yield* Effect.forkIn(Stream.runForEach(ShemProvider.events, (e) => e.actor.startsWith("hbtap/") && e.wire === "element" && e.toCaller === undefined ? Queue.offer(events, e.wire) : Effect.void), scope)
  yield* Effect.yieldNow
  const call = Actor.client(Tap)().pour({ name, first, size }) as never as import("effect").Channel.Channel<string, unknown, number, { count: number; size: number }>
  const pull = yield* Ch.toTransform(call)(Queue.take(input) as never, scope)
  return {
    read: (n = 1) => Effect.gen(function* () { for (let i = 0; i < n; i++) yield* pull }),
    send: (count: number, size: number) => Effect.andThen(Queue.offer(input, { count, size }), Queue.take(events))
  }
})
const total = (name: string) => Actor.client(Tally)({ name }).total() as Effect.Effect<number, never, ShemProvider.ShemProvider>
const ping = Actor.client(Tap)().ping() as Effect.Effect<string, never, ShemProvider.ShemProvider>

/** The actor checks on one provider. Each call starts with its first read, so its caller then holds `first - 1`. */
const actorChecks = (p: string) => ({
  bound: Effect.scoped(Effect.gen(function* () {
    const s = yield* opened(`${p}-bound`, 10_001, 1, yield* Effect.scope)
    yield* s.read()
    assert.equal(yield* total(`${p}-bound`), 10_001, "the first turn's elements are answered")
    yield* s.send(1, 1)
    assert.equal(yield* total(`${p}-bound`), 10_001, "a turn that would leave its caller holding 10,001 waits")
    assert.equal(yield* ping, "pong", "the actor's other messages go on meanwhile")
    yield* s.read()
    assert.equal(yield* total(`${p}-bound`), 10_002, "once its caller reads one, the turn is applied")
    yield* s.send(2, 1)
    yield* s.read()
    assert.equal(yield* total(`${p}-bound`), 10_002, "a turn of 2 waits while its caller holds 9,999 (+ 2 > 10,000)")
    yield* s.read()
    assert.equal(yield* total(`${p}-bound`), 10_004, "and is applied whole once there is room for both")
  })),
  whole: Effect.scoped(Effect.gen(function* () {
    const s = yield* opened(`${p}-whole`, 12_001, 1, yield* Effect.scope)
    yield* s.read()
    assert.equal(yield* total(`${p}-whole`), 12_001, "a turn of 12,001 is admitted whole where nothing is held")
    yield* s.send(1, 1)
    yield* s.read(2_000)
    assert.equal(yield* total(`${p}-whole`), 12_001, "the next waits while its caller holds 10,000")
    yield* s.read()
    assert.equal(yield* total(`${p}-whole`), 12_002, "and goes on at 9,999")
    const big = yield* opened(`${p}-big`, 2, 9_000_000, yield* Effect.scope)
    yield* big.read()
    assert.equal(yield* total(`${p}-big`), 2, "a turn of 18,000,000 characters is admitted whole where nothing is held")
    yield* big.send(1, 1)
    assert.equal(yield* total(`${p}-big`), 2, "an element longer than 8,000,000 characters is held alone")
    yield* big.read()
    assert.equal(yield* total(`${p}-big`), 3, "then the next")
  })),
  chars: Effect.scoped(Effect.gen(function* () {
    const s = yield* opened(`${p}-chars`, 2, 5_000_000, yield* Effect.scope)
    yield* s.read()
    yield* s.send(1, 2_999_990)
    assert.equal(yield* total(`${p}-chars`), 3, "5,000,002 + 2,999,992 characters is within 8,000,000")
    yield* s.send(1, 7)
    assert.equal(yield* total(`${p}-chars`), 3, "a turn past 8,000,000 characters (by 3) waits")
    yield* s.read()
    assert.equal(yield* total(`${p}-chars`), 4, "and is applied once its caller reads")
  })),
  away: Effect.gen(function* () {
    yield* Effect.scoped(Effect.gen(function* () {
      const s = yield* opened(`${p}-away`, 10_001, 1, yield* Effect.scope)
      yield* s.read()
      yield* s.send(1, 1)
      assert.equal(yield* total(`${p}-away`), 10_001, "the turn waits")
    }))
    // (the caller went away: its call interrupted, the turn that waited reaches an invocation that has ended)
    assert.equal(yield* ping, "pong")
    assert.equal(yield* total(`${p}-away`), 10_001, "the turn that waited is not applied to the ended invocation")
    yield* Effect.scoped(Effect.gen(function* () {
      const s = yield* opened(`${p}-after`, 3, 1, yield* Effect.scope)
      yield* s.read(3)
      yield* s.send(1, 1)
      assert.equal(yield* total(`${p}-after`), 4, "the actor goes on for its next caller")
    }))
  })
})

const onMemory = <A>(body: Effect.Effect<A, unknown, ShemProvider.ShemProvider>) =>
  Effect.scoped(Effect.flatMap(Layer.build(server()), (ctx) => Effect.provide(body, ctx)))
const onSqlite = <A>(body: Effect.Effect<A, unknown, ShemProvider.ShemProvider>) =>
  Effect.scoped(Effect.flatMap(Layer.build(server(ShemProvider.sqliteStore(join(tempDir(join(tmpdir(), "shem-hb-")), "shem.db")))), (ctx) => Effect.provide(body, ctx)))

/** The function checks: through the provider (`ShemProvider.remote`), as Effect code elsewhere calls it. The run starts
 *  with the first read. */
const fnClient = ShemProvider.remote({ functions: [Gen] }).pipe(Layer.provide(ShemProvider.register(Gen).pipe(Layer.provide(gen), Layer.provideMerge(ShemProvider.memory))), Layer.provide(quiet))
const fnCall = (first: number, firsts: number, size: number, scope: Scope.Scope) => Effect.gen(function* () {
  made.n = 0; made.at.clear(); made.interrupted = 0
  const call = Fn.client(Gen)({ first, firsts, size }) as never as import("effect").Channel.Channel<string, unknown, void>
  const pull = yield* Ch.toTransform(call)(Effect.never as never, scope)
  yield* pull
  return pull
})
/** The run has had every chance to go on (its fiber and the event loop run), and has produced exactly `n`. */
const settled = (n: number) => Effect.gen(function* () {
  for (let i = 0; i < 20; i++) { yield* Effect.yieldNow; yield* Effect.promise(() => new Promise((r) => setImmediate(r))) }
  assert.equal(made.n, n, `the run produced ${made.n}, not ${n}`)
})
const fnBound = Effect.scoped(Effect.gen(function* () {
  const pull = yield* fnCall(1, 1, 1, yield* Effect.scope)
  yield* Deferred.await(reached(10_002))
  yield* settled(10_002)   // (one read, 10,000 held by its caller, one held by the run)
  yield* pull
  yield* Deferred.await(reached(10_003))
  yield* settled(10_003)
})).pipe(Effect.provide(fnClient))
const fnLarge = Effect.scoped(Effect.gen(function* () {
  const pull = yield* fnCall(9_000_000, 2, 1, yield* Effect.scope)
  yield* Deferred.await(reached(3))
  yield* settled(3)   // (one read, the second, long, held alone, the third held by the run)
  yield* pull
  yield* Deferred.await(reached(10_003))
  yield* settled(10_003)
})).pipe(Effect.provide(fnClient))
const fnChars = Effect.scoped(Effect.gen(function* () {
  const pull = yield* fnCall(1, 1, 1_000_000, yield* Effect.scope)
  // (one read; 7 × 1,000,002 characters held; the 8th held by the run, as it would pass 8,000,000)
  yield* Deferred.await(reached(9))
  yield* settled(9)
  yield* pull
  yield* Deferred.await(reached(10))
  yield* settled(10)
})).pipe(Effect.provide(fnClient))
const fnAway = Effect.gen(function* () {
  yield* Effect.scoped(Effect.gen(function* () {
    yield* fnCall(1, 1, 1, yield* Effect.scope)
    yield* Deferred.await(reached(10_002))
  }))
  assert.equal(made.interrupted, 1, "the run waiting for room is interrupted once its caller goes away")
}).pipe(Effect.provide(fnClient))


const memory = actorChecks("m"), sqlite = actorChecks("s")
await Effect.runPromise(Effect.gen(function* () {
  yield* check("HB-1 memory: an actor's turn waits while its caller holds 10,000 elements unread, other messages go on, and it is applied once the caller reads", onMemory(memory.bound))
  yield* check("HB-2 memory: a whole turn, and a single element, is admitted where nothing is held", onMemory(memory.whole))
  yield* check("HB-3 memory: the 8,000,000-character bound", onMemory(memory.chars))
  yield* check("HB-4 memory: a caller that goes away releases the actor at once", onMemory(memory.away))
  yield* check("HB-5 SQLite: an actor's turn waits at the bound, and goes on once the caller reads", onSqlite(sqlite.bound))
  yield* check("HB-6 SQLite: a whole turn, and a single element, is admitted where nothing is held", onSqlite(sqlite.whole))
  yield* check("HB-7 SQLite: the 8,000,000-character bound", onSqlite(sqlite.chars))
  yield* check("HB-8 SQLite: a caller that goes away releases the actor at once", onSqlite(sqlite.away))
  yield* check("HB-9 a function run called through the provider runs ahead until its caller holds 10,000, then waits for a read", fnBound)
  yield* check("HB-10 a function run's element longer than 8,000,000 characters is held alone", fnLarge)
  yield* check("HB-11 a function run waits at 8,000,000 characters", fnChars)
  yield* check("HB-12 a function run waiting for room is interrupted once its caller goes away", fnAway)
}))
process.exit(failed ? 1 : 0)
