/**
 * A caller over HTTP holds its producer back as a caller in Effect code does (`internal/bounds.ts`): `Http.handler`
 * takes an element from the call only as the response's body is read, so a client that does not read leaves the
 * handler, the call's caller, holding what the actor answered, and the actor's turn that would leave it holding more
 * than 10,000 elements waits until the client reads. Before, the handler took every element as it came and queued it
 * in the body, so the turn was applied at once whatever the client read: HB-H1 failed.
 *
 * Handshakes, not times: an element reached its actor when the provider's event stream says so (its turn is tried, and
 * waits for room or not, in
 * that same step).
 *
 * Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Logger, Queue, Schema, Stream } from "effect"
import { Actor, Call, Http, Method, ShemProvider } from "../src/shem/index.js"

let failed = false
const check = (name: string, body: Effect.Effect<void, unknown, never>) => Effect.gen(function* () {
  const exit = yield* Effect.exit(Effect.timeout(Effect.suspend(() => body), "60 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(exit.cause).split("\n").slice(0, 16).join("\n  ")}`) }
})

const Tally = Actor.define("hbtallyh", { methods: { add: { argument: { by: Schema.Number } }, total: { result: Schema.Number } } })
const tally = Actor.implement(Tally)({
  state: Schema.Number,
  on: { start: () => ({ state: 0 }) },
  methods: { add: ({ state, argument }) => ({ state: state + argument.by }), total: ({ state, succeed }) => [succeed(state)] }
})
/** `pour`: `first` one-character elements at its start, then `count` more for each `{ count }` it receives; each turn
 *  adds what it answered to the tally. */
const Tap = Actor.define("hbtaph", { methods: {
  pour: { argument: { first: Schema.Number }, receives: Schema.Struct({ count: Schema.Number }), emits: Schema.String, result: Schema.Number } } })
const tap = Actor.implement(Tap)({
  methods: {
    pour: Method.implement(Tap.methods.pour)({
      calls: { add: Call.one(Tally.methods.add) },
      on: {
        start: ({ argument, trigger, emit }) => [...Array.from({ length: argument.first }, () => emit("x")), trigger.add({ by: argument.first }, Actor.idFor(Tally)())],
        received: ({ element, trigger, emit }) => [...Array.from({ length: element.count }, () => emit("x")), trigger.add({ by: element.count }, Actor.idFor(Tally)())]
      }
    })
  }
})
const server = ShemProvider.host(tap, tally).pipe(Layer.provideMerge(ShemProvider.memory), Layer.provide(Logger.layer([])))
const total = Actor.client(Tally)().total() as Effect.Effect<number, never, ShemProvider.ShemProvider>

await Effect.runPromise(Effect.gen(function* () {
  yield* check("HB-H1 a client over HTTP that does not read holds the actor's turn back at 10,000 elements, and lets it go on as it reads", Effect.scoped(Effect.gen(function* () {
    const handle = yield* Http.handler(Tap, Tally)
    // (the provider's system: how many messages wait for room for a caller's elements)
    const provider = yield* ShemProvider.ShemProvider
    const system = (provider as unknown as Record<symbol, { readonly roomWaits: Map<string, unknown>; readonly unread: Map<string, { readonly sizes: ReadonlyArray<number> }> }>)[Symbol.for("shem/internal/system")]!
    const waiting = () => system.roomWaits.size
    const held = () => [...system.unread.values()].reduce((a, u) => a + u.sizes.length, 0)
    /** The handler has taken from the call all it will take until the client reads more: what the caller holds no
     *  longer changes while every fiber and the event loop run. */
    const quiet = Effect.gen(function* () {
      for (;;) {
        const was = held()
        for (let i = 0; i < 20; i++) { yield* Effect.yieldNow; yield* Effect.promise(() => new Promise((r) => setImmediate(r))) }
        if (held() === was) return
      }
    })
    const reached = yield* Queue.unbounded<void>()
    yield* Effect.forkScoped(Stream.runForEach(ShemProvider.events, (e) => e.actor.startsWith("hbtaph/") && e.wire === "element" && e.toCaller === undefined ? Queue.offer(reached, undefined) : Effect.void))
    yield* Effect.yieldNow
    const encoder = new TextEncoder()
    let feed!: ReadableStreamDefaultController<Uint8Array>
    const body = new ReadableStream<Uint8Array>({ start: (c) => { feed = c } })
    feed.enqueue(encoder.encode(JSON.stringify({ argument: { first: 12_000 } }) + "\n"))
    const response = yield* Effect.promise(() => handle(new Request("http://shem/hbtaph/arg%3A/pour", { method: "POST", body, duplex: "half" } as RequestInit)))
    assert.equal(response.status, 200)
    const reader = response.body!.pipeThrough(new TextDecoderStream()).getReader()
    let buffered = ""
    /** Read `n` lines of the answer. */
    const readLines = (n: number) => Effect.promise(async () => {
      for (let got = 0; got < n;) {
        const i = buffered.indexOf("\n")
        if (i >= 0) { buffered = buffered.slice(i + 1); got++; continue }
        const { value, done } = await reader.read()
        if (done) throw new Error("the answer ended")
        buffered += value
      }
    })
    const send = (count: number) => Effect.andThen(Effect.sync(() => feed.enqueue(encoder.encode(JSON.stringify({ element: { count } }) + "\n"))), Queue.take(reached))
    const applied = (n: number) => Effect.gen(function* () { for (;;) { const t = yield* total; if (t === n) return; yield* Effect.yieldNow } })
    yield* readLines(1)
    yield* applied(12_000)   // (a turn of 12,000, admitted whole where nothing is held)
    yield* quiet   // (the handler has taken all it will take)
    yield* send(1)
    assert.equal(waiting(), 1, "the turn waits for room while the client has read only one line")
    assert.equal(yield* total, 12_000)
    yield* readLines(2_000)
    yield* applied(12_001)
    yield* Effect.promise(() => reader.cancel())
  })).pipe(Effect.provide(server)))
}))
process.exit(failed ? 1 : 0)
