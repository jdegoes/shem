/**
 * What a callee holds of a sender's input is bounded on memory and SQLite as on every provider (`internal/bounds.ts`,
 * ticket 111): at most `HELD_INPUT_ELEMENTS` (10,000) elements of one sender on one invocation, unapplied, before that
 * sender waits; and an actor caller holds at most `HELD_ELEMENTS` of its callee's output unapplied before the callee's
 * turn waits. So a stream between two parties is bounded both ways, and nothing a provider queues for a slow party
 * grows past the bounds. Before, a sender in Effect code fed its input as fast as it came and an actor's turn sent
 * whatever it sent, so what waited behind a turn waiting for room (memory's `roomWaits`) grew without bound.
 *
 * Each check streams numbers from a counter (`pulled`: how many the caller's Channel took from its input) and holds
 * one party back, then checks the caller stopped taking at the bound, and, once let go, that every number arrives once
 * and in order (nothing lost or reordered):
 * - IB1: a caller in Effect code to an actor that echoes; the caller reads one, then no more, so the actor's turns wait
 *   for its room (10,000 output held) and what the caller sends waits behind them (10,000 input): the caller takes
 *   20,002 (one read, one in hand).
 * - IB2: through an actor relaying to an echoing actor: each of the four streams (the caller's input to the relay, the
 *   relay's to the echo, the echo's output to the relay, the relay's to the caller) holds 10,000: 40,002.
 * - IB3: through an actor feeding a function run that takes one element, then waits: the run's input holds 10,000,
 *   the caller's input to the actor 10,000: 20,002 (one taken by the run and read, one in hand).
 * - IB4: a caller in Effect code to a function through the provider: the run pulls its caller's input, so the caller
 *   takes only what the run took.
 * - IB8: a client over HTTP (a request body read as it is pulled) to `Http.handler`, the actor echoing, the client not
 *   reading the answer: the handler reads the body only as its call has room, so the client is asked for 20,002 lines
 *   and a few the handler's own readers hold (its decoder's and line splitter's queues: 16 at most).
 * - IB9: a caller in Effect code over `Http.provider` to that handler: its body takes an element only as fetch reads
 *   it, so the caller takes those, and the body's own queue (64).
 * By count on memory (elements of 8 characters), and by characters on SQLite (elements of 500,000 characters, 16 of
 * which fill a stream's 8,000,000): with a store, a sender keeps what it sent with its snapshot until its receiver's
 * holds it, so each turn of a sender saves what its stream holds, and 10,000 in flight make the check slow, not wrong.
 * Handshakes, not times: "stopped" is the counter unchanged once every fiber and the event loop have had their turns
 * (`settled`), after it reached the bound. A check is judged by its progress, not by a wall (ticket 590: IB1 and IB2
 * hit a fixed 60 s under the suite's load, saying neither how far they had got nor whether they had stopped): it fails
 * once what it is heard by (what the caller took from its input, and what it read of the output) has not changed for
 * `STALLED`, saying both, so a slow run passes and a stopped one says where it stopped.
 *
 * Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Deferred, Effect, Exit, Fiber, Layer, Logger, Schema, Scope } from "effect"
import type { Pull } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Http, Method, ShemProvider } from "../src/shem/index.js"
import { tempDir } from "./temp.js"

let failed = false
/** No change for this long (ms) in what a check is heard by is a stopped check: a guard on progress only. */
const STALLED = 60_000
/** What the running check is heard by: how many elements its caller took from its input, and read of the output. */
const heard = { took: 0, read: 0 }
/** `body`, failed once `heard` has not changed for `STALLED` (looked at each second): none while it goes on. */
const progressing = (body: Effect.Effect<string, unknown, never>): Effect.Effect<string, unknown, never> => {
  const watch: Effect.Effect<never, Error> = Effect.gen(function* () {
    let was = "", since = performance.now()
    for (;;) {
      const now = `the caller took ${heard.took} from its input and read ${heard.read} of the output`
      if (now !== was) { was = now; since = performance.now() }
      if (performance.now() - since >= STALLED) return yield* Effect.fail(new Error(`made no progress for ${STALLED / 1000} s: ${now}`))
      yield* Effect.sleep("1 second")
    }
  })
  return Effect.raceFirst(body, watch)
}
const check = (name: string, body: Effect.Effect<string, unknown, never>) => Effect.gen(function* () {
  heard.took = 0; heard.read = 0
  const exit = yield* Effect.exit(progressing(Effect.suspend(() => body)))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name} (${exit.value})`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})
const quiet = Logger.layer([])

const Echo = Actor.define("ibecho", { make: { name: Schema.String }, methods: { echo: { receives: Schema.String, emits: Schema.String, result: Schema.Number } } })
const echo = Actor.implement(Echo)({
  methods: { echo: Method.implement(Echo.methods.echo)({ on: { received: ({ element, emit }) => [emit(element)] } }) }
})
/** Relays what it receives to an echo (its own, by `name`), and the echo's output to its caller. */
const Relay = Actor.define("ibrelay", { methods: { relay: { argument: Schema.String, receives: Schema.String, emits: Schema.String, result: Schema.Number } } })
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
const Take = Fn.define("ibtake", { receives: Schema.String, emits: Schema.String, result: Schema.Number })
const take = Fn.implement(Take)(() => Ch.fromTransform((upstream: Pull.Pull<string, unknown, unknown>) => Effect.sync(() =>
  Effect.suspend(() => { const first = gate.took === 0; return Effect.tap(first ? upstream : Effect.andThen(Deferred.await(gate.open), upstream), () => Effect.sync(() => { gate.took++ })) }))) as never)
/** Feeds what it receives to a run of `ibtake`, and the run's output to its caller. */
const Feeder = Actor.define("ibfeeder", { make: { name: Schema.String }, methods: { feed: { receives: Schema.String, emits: Schema.String, result: Schema.Number } } })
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

const server = (store?: Layer.Layer<ShemProvider.Store>) => {
  const hosted = Layer.mergeAll(ShemProvider.host(echo, relay), ShemProvider.host(feeder).pipe(Layer.provide(take)))
  return (store ? hosted.pipe(Layer.provideMerge(ShemProvider.persistent), Layer.provide(store)) : hosted.pipe(Layer.provideMerge(ShemProvider.memory))).pipe(Layer.provide(quiet))
}
const onMemory = <A>(body: Effect.Effect<A, unknown, ShemProvider.ShemProvider>) =>
  Effect.scoped(Effect.flatMap(Layer.build(server()), (ctx) => Effect.provide(body, ctx)))
const onSqlite = <A>(body: Effect.Effect<A, unknown, ShemProvider.ShemProvider>) =>
  Effect.scoped(Effect.flatMap(Layer.build(server(ShemProvider.sqliteStore(join(tempDir(join(tmpdir(), "shem-ib-")), "shem.db")))), (ctx) => Effect.provide(body, ctx)))

/** Every fiber and the event loop have had their turns. */
const turns = Effect.gen(function* () { for (let i = 0; i < 20; i++) { yield* Effect.yieldNow; yield* Effect.promise(() => new Promise((r) => setImmediate(r))) } })
/** The elements a stream carries: `i` in six digits, padded with `x` so its JSON is `size` characters (8 at least). */
const item = (i: number, size: number) => String(i).padStart(6, "0") + "x".repeat(Math.max(0, size - 8))
const indexOf = (v: string) => Number(v.slice(0, 6))
/** A call fed from a counter (elements of `size` characters of JSON), opened in `scope`: its output's next element's
 *  index (`next`), and how many it took (`pulled`). A call starts with its first read: that one is made at once, in the
 *  background, so its caller then holds what the call answers after the first. */
const fed = (call: unknown, scope: Scope.Scope, size: number) => Effect.gen(function* () {
  const counter = { pulled: 0 }
  const input = Effect.sync(() => { heard.took = counter.pulled + 1; return item(counter.pulled++, size) }) as Pull.Pull<string, never, void>
  const pull0 = (yield* Ch.toTransform(call as import("effect").Channel.Channel<string, unknown, number, string, never, void>)(input as never, scope)) as Effect.Effect<string, unknown>
  const pull = Effect.map(pull0, (v) => { heard.read++; return indexOf(v) })
  const first = yield* Effect.forkIn(pull, scope)
  let joined = false
  const next = Effect.suspend(() => { if (joined) return pull; joined = true; return Fiber.join(first) })
  return { counter, next }
})
/** The caller took at least `at`, then stopped: what it took, checked to be within [`at`, `most`]. Stopped means no
 *  progress over 200 rounds of turns; past `most` fails at once, so a caller that goes on slowly (over HTTP, a line a
 *  fetch read at a time) fails too, not only one that runs ahead between two looks. */
const stopsAt = (counter: { readonly pulled: number }, at: number, most: number) => Effect.gen(function* () {
  for (let last = -1, still = 0; ; ) {
    yield* turns
    assert.ok(counter.pulled <= most, `the caller took ${counter.pulled} elements from its input, past the ${most} the bounds leave it`)
    if (counter.pulled !== last) { last = counter.pulled; still = 0; continue }
    if (++still <= 200) continue
    assert.ok(counter.pulled >= at, `the caller stopped at ${counter.pulled} elements, short of the ${at} the bounds let it send`)
    return counter.pulled
  }
})
/** The next `n` elements are `from`, `from + 1`, ...: none lost, none twice, in order. */
const inOrder = (next: Effect.Effect<number, unknown>, from: number, n: number) => Effect.gen(function* () {
  for (let i = from; i < from + n; i++) { const v = yield* next; if (v !== i) assert.fail(`element ${i - from} of the output is ${v}, not ${i}`) }
})

/** A shape: elements of `size` characters, `fill` of which fill a stream (10,000 by count; by characters, 8,000,000 in
 *  all), and how many to read once let go. */
type Shape = { readonly size: number; readonly fill: number; readonly after: number }
const byCount: Shape = { size: 8, fill: 10_000, after: 30_000 }
const byChars: Shape = { size: 500_000, fill: 16, after: 100 }
const ib1 = (sh: Shape, name: string) => Effect.scoped(Effect.gen(function* () {
  const { counter, next } = yield* fed(Actor.client(Echo)({ name }).echo(), yield* Effect.scope, sh.size)
  // (one read; its output held; its input behind the turn waiting; one in hand)
  const took = yield* stopsAt(counter, 2 * sh.fill + 1, 2 * sh.fill + 2)
  yield* inOrder(next, 0, sh.after)
  return `took ${took} unread; then ${sh.after} in order`
}))
const ib2 = (sh: Shape, name: string) => Effect.scoped(Effect.gen(function* () {
  const { counter, next } = yield* fed(Actor.client(Relay)().relay(name), yield* Effect.scope, sh.size)
  const took = yield* stopsAt(counter, 4 * sh.fill + 1, 4 * sh.fill + 2)
  yield* inOrder(next, 0, sh.after)
  return `took ${took} unread; then ${sh.after} in order`
}))
const ib3 = (sh: Shape, name: string) => Effect.scoped(Effect.gen(function* () {
  gate.open = Deferred.makeUnsafe<void>(); gate.took = 0
  const { counter, next } = yield* fed(Actor.client(Feeder)({ name }).feed(), yield* Effect.scope, sh.size)
  // (one taken by the run and read; the run's input full; the actor's input full; one in hand)
  const took = yield* stopsAt(counter, 2 * sh.fill + 1, 2 * sh.fill + 2)
  assert.equal(gate.took, 1, "the run took one element")
  Deferred.doneUnsafe(gate.open, Exit.void)
  yield* inOrder(next, 0, sh.after)
  return `took ${took} with the run holding back; then ${sh.after} in order`
}))
const fnClient = ShemProvider.remote({ functions: [Take] }).pipe(Layer.provide(ShemProvider.register(Take).pipe(Layer.provide(take), Layer.provideMerge(ShemProvider.memory))), Layer.provide(quiet))
const ib4 = Effect.scoped(Effect.gen(function* () {
  gate.open = Deferred.makeUnsafe<void>(); gate.took = 0
  const { counter, next } = yield* fed(Fn.client(Take)(undefined), yield* Effect.scope, 8)
  assert.equal(yield* next, 0)
  yield* turns
  const took = yield* stopsAt(counter, 1, 1)
  Deferred.doneUnsafe(gate.open, Exit.void)
  yield* inOrder(next, 1, 30_000)
  return `took ${took} while the run waited; then 30,000 in order`
})).pipe(Effect.provide(fnClient))

/** Over HTTP: the handler served from memory, the actor echoing. */
const overHttp = (body: (handle: (request: Request) => Promise<Response>) => Effect.Effect<string, unknown, ShemProvider.ShemProvider>) =>
  onMemory(Effect.flatMap(Http.handler(Echo) as Effect.Effect<(request: Request) => Promise<Response>, never, ShemProvider.ShemProvider>, body))
const ib8 = overHttp((handle) => Effect.gen(function* () {
  const counter = { pulled: 0 }
  const enc = new TextEncoder()
  // (a line each time the handler pulls, none ahead: highWaterMark 0)
  const body = new ReadableStream<Uint8Array>({ pull: (c) => { heard.took = counter.pulled + 1; c.enqueue(enc.encode(JSON.stringify({ element: item(counter.pulled++, 8) }) + "\n")) } }, { highWaterMark: 0 })
  const response = yield* Effect.promise(() => handle(new Request("http://shem/ibecho/" + encodeURIComponent(`arg:${JSON.stringify({ name: "h8" })}`) + "/echo", { method: "POST", body, duplex: "half" } as RequestInit)))
  assert.equal(response.status, 200)
  const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
  // (one chunk of the answer read: the call has begun; then none)
  yield* Effect.promise(() => reader.read())
  const took = yield* stopsAt(counter, 20_001, 20_002 + 16)
  yield* Effect.promise(() => reader.cancel())
  return `the client was asked for ${took} lines unread`
}))
const ib9 = overHttp((handle) => Effect.gen(function* () {
  const client = ShemProvider.remote({ actors: [Echo] }).pipe(Layer.provideMerge(Http.provider("http://shem.test", { fetch: (i, init) => handle(new Request(i as string, init)) })))
  return yield* Effect.scoped(Effect.gen(function* () {
    const { counter, next } = yield* fed(Actor.client(Echo)({ name: "h9" }).echo(), yield* Effect.scope, 8)
    const took = yield* stopsAt(counter, 20_001, 20_002 + 16 + 64)
    yield* inOrder(next, 0, 30_000)
    return `took ${took} unread; then 30,000 in order`
  })).pipe(Effect.provide(client))
}))

await Effect.runPromise(Effect.gen(function* () {
  yield* check("IB1 memory: a caller in Effect code sending to an actor whose turns wait takes no more from its input once the actor holds 10,000 of it", onMemory(ib1(byCount, "m1")))
  yield* check("IB2 memory: through an actor relaying to an actor, every stream holds at most 10,000 unapplied, both ways", onMemory(ib2(byCount, "m2")))
  yield* check("IB3 memory: an actor feeding a function run that does not take waits once the run holds 10,000 of its input", onMemory(ib3(byCount, "m3")))
  yield* check("IB4 SQLite: a caller in Effect code sending to an actor whose turns wait takes no more once the actor holds 8,000,000 characters of it", onSqlite(ib1(byChars, "s1")))
  yield* check("IB5 SQLite: through an actor relaying to an actor, every stream holds at most 8,000,000 characters unapplied, both ways", onSqlite(ib2(byChars, "s2")))
  yield* check("IB6 SQLite: an actor feeding a function run that does not take waits once the run holds 8,000,000 characters of its input", onSqlite(ib3(byChars, "s3")))
  yield* check("IB7 a caller in Effect code calling a function through the provider takes from its input only what the run took", ib4)
  yield* check("IB8 Http.handler reads a request's body only as its call has room: a client that does not read is asked for no more", ib8)
  yield* check("IB9 a caller in Effect code over Http.provider takes from its input only as the request's body is read", ib9)
}))
process.exit(failed ? 1 : 0)
