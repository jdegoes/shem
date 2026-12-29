/**
 * Ticket 5: everything the client API does, through HTTP. `Http.handler` serves creation (`POST /<actor>`), receipts
 * (`POST /<actor>/<key>/<method>/receipts`, then `.../receipts/<handle>`) and methods and functions that receive (their
 * body NDJSON: `{"argument": ...}` for a call with one, then one line per element); `Http.provider` uses them, so `Actor.create`,
 * `.submit`, `Invocation.attach` and a call that receives work through it as on memory. Last, the same over a real
 * HTTP server and Node's own `fetch`, whose request body streams while the answer does. Prints `ok - <name>`.
 */
import assert from "node:assert/strict"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { Readable } from "node:stream"
import { Cause, Deferred, Effect, Exit, Layer, Option, Schema } from "effect"
import * as Ch from "effect/Channel"
import type * as Pull from "effect/Pull"
import { Actor, Fn, Http, Invocation, ShemProvider, Method } from "../src/shem/index.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("http-receipts")

const ok = (name: string) => console.log(`ok - ${name}`)

const Counter = Actor.define("hrcounter", {
  make: { start: Schema.Number },
  methods: {
    next: { result: Schema.Number },
    count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String },
    // (each element but 0 emitted times ten and added up; 0 ends it with the sum)
    feed: { argument: { scale: Schema.Number }, receives: Schema.Number, emits: Schema.Number, result: Schema.Number },
    // (receives only: the sum once 0 comes)
    sum: { receives: Schema.Number, result: Schema.Number }
  }
})
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    count: Method.implement(Counter.methods.count)({ on: { start: ({ argument, emit, succeed }) => [...Array.from({ length: argument.to }, (_, i) => emit(i + 1)), succeed("done")] } }),
    feed: Method.implement(Counter.methods.feed)({
      state: Schema.Struct({ scale: Schema.Number, sum: Schema.Number }),
      on: { start: ({ argument }) => ({ state: { scale: argument.scale, sum: 0 } }),
        received: ({ state, element, emit, succeed }) => element === 0 ? [succeed(state.sum)] : { state: { ...state, sum: state.sum + element }, do: [emit(element * state.scale)] } }
    }),
    sum: Method.implement(Counter.methods.sum)({
      state: Schema.Number, on: { start: () => ({ state: 0 }), received: ({ state, element, succeed }) => element === 0 ? [succeed(state)] : { state: state + element } }
    })
  }
})
const Total = Fn.define("hrtotal", { argument: { start: Schema.Number }, receives: Schema.Number, emits: Schema.Number, result: Schema.Number })
// (a running total of what it is sent, from `start`, each emitted; 0 ends it with the total)
const total = Fn.implement(Total)(({ start }) => Ch.fromTransform((input: Pull.Pull<number, unknown, unknown>) => Effect.sync(() => {
  let sum = start
  return Effect.flatMap(Effect.orDie(input), (n) => n === 0 ? Cause.done(sum) : Effect.sync(() => { sum += n; return sum }))
})) as never)

const program = Effect.gen(function* () {
  const server = yield* Layer.build(Layer.mergeAll(ShemProvider.host(counter), total).pipe(Layer.provideMerge(ShemProvider.memory)))
  const handle = yield* Effect.provide(Http.handler(Counter, Total), server)
  const post = (path: string, body?: string, headers: Record<string, string> = {}) => Effect.promise(async () => {
    const r = await handle(new Request(`http://x${path}`, { method: "POST", headers, ...(body === undefined ? {} : { body }) }))
    return { status: r.status, text: await r.text() }
  })

  // HR1. The routes, by hand.
  const made = yield* post("/hrcounter", JSON.stringify({ start: 7 }))
  assert.equal(made.status, 200)
  const key = (JSON.parse(made.text) as { key: string }).key
  assert.ok(key.startsWith("create:"), `a created actor's key: ${made.text}`)
  const k = encodeURIComponent(key)
  assert.deepEqual(yield* post(`/hrcounter/${k}/next`), { status: 200, text: "8" })
  assert.equal((yield* post("/nosuch", "{}")).status, 404)
  assert.equal((yield* post("/hrcounter", JSON.stringify({ start: "seven" }))).status, 400)
  const submitted = yield* post(`/hrcounter/${k}/next/receipts`, undefined, { "idempotency-key": "hr1" })
  assert.equal(submitted.status, 202)
  const receipt = JSON.parse(submitted.text) as { actor: { actor: string; key: string }; method: string; handle: string }
  assert.deepEqual([receipt.actor, receipt.method], [{ actor: "hrcounter", key }, "next"])
  assert.deepEqual(yield* post(`/hrcounter/${k}/next/receipts/${encodeURIComponent(receipt.handle)}`), { status: 200, text: "9" })
  // (attached twice: the same end)
  assert.deepEqual(yield* post(`/hrcounter/${k}/next/receipts/${encodeURIComponent(receipt.handle)}`), { status: 200, text: "9" })
  // (a handle never submitted has no record: 404, tagged ReceiptNotFound, ticket 32; a receipt's call takes no argument)
  const never = yield* post(`/hrcounter/${k}/next/receipts/never`)
  assert.equal(never.status, 404)
  assert.equal((JSON.parse(never.text) as { error: { _tag: string } }).error._tag, "ReceiptNotFound")
  assert.equal((yield* post(`/hrcounter/${k}/next/receipts/${encodeURIComponent(receipt.handle)}`, "{}")).status, 400)
  assert.equal((yield* post(`/hrcounter/${k}/next/other`)).status, 404)
  const streamed = JSON.parse((yield* post(`/hrcounter/${k}/count/receipts`, JSON.stringify({ to: 2 }))).text) as { handle: string }
  assert.equal((yield* post(`/hrcounter/${k}/count/receipts/${encodeURIComponent(streamed.handle)}`)).text, '{"element":1}\n{"element":2}\n{"result":"done"}\n')
  assert.equal((yield* post(`/hrcounter/${k}/feed`, '{"argument":{"scale":3}}\n{"element":1}\n{"element":2}\n{"element":0}\n')).text, '{"element":3}\n{"element":6}\n{"result":3}\n')
  assert.equal((yield* post(`/hrcounter/${k}/sum`, '{"element":4}\n{"element":5}\n{"element":0}\n')).text, '{"result":9}\n')
  assert.equal((yield* post(`/hrcounter/${k}/feed`, '{"argument":{"scale":3}}\n{"element":"x"}\n')).text, '{"defect":"element 1 sent does not match the method\'s Schema"}\n')
  assert.equal((yield* post("/fn/hrtotal", '{"argument":{"start":10}}\n{"element":1}\n{"element":2}\n{"element":0}\n')).text, '{"element":11}\n{"element":13}\n{"result":13}\n')
  ok("HR1 Http.handler serves creation, submission, re-attachment, and methods and functions that receive (NDJSON in)")

  // HR2. Http.provider uses them: the ordinary client API, over the handler.
  const client = ShemProvider.remote({ actors: [Counter], functions: [Total] }).pipe(Layer.provideMerge(
    Http.provider("http://shem.test", { fetch: (i, init) => handle(new Request(i as string, init)) })))
  yield* Effect.gen(function* () {
    const c = yield* Actor.create(Counter)({ start: 100 })
    assert.equal(yield* c.next(), 101)
    const r = yield* c.next.submit()
    assert.equal(yield* Effect.flatMap(Invocation.attach(Counter)(r), (call) => call), 102)
    const rs = yield* c.count.submit({ to: 3 })
    assert.deepEqual(Array.from(yield* Effect.flatMap(Invocation.attach(Counter)(rs), (call) => Ch.runCollect(call))), [1, 2, 3])
    const fed: Array<number> = []
    const sum = yield* Ch.runForEach(Ch.pipeTo(Ch.fromIterable([1, 2, 3, 0]), c.feed({ scale: 10 })), (x: number) => Effect.sync(() => { fed.push(x) }))
    assert.deepEqual([fed, sum], [[10, 20, 30], 6])
    assert.equal(yield* Ch.runDrain(Ch.pipeTo(Ch.fromIterable([7, 8, 0]), c.sum())), 15)
    // a receipt of a method that receives: what the re-attached caller pipes in goes to the invocation
    const rf = yield* c.feed.submit({ scale: 2 })
    const refed: Array<number> = []
    const resum = yield* Effect.flatMap(Invocation.attach(Counter)(rf), (call) => Ch.runForEach(Ch.pipeTo(Ch.fromIterable([4, 5, 0]), call), (x: number) => Effect.sync(() => { refed.push(x) })))
    assert.deepEqual([refed, resum], [[8, 10], 9])
    const running: Array<number> = []
    const t = yield* Ch.runForEach(Ch.pipeTo(Ch.fromIterable([1, 2, 0]), Fn.client(Total)({ start: 5 })), (x: number) => Effect.sync(() => { running.push(x) }))
    assert.deepEqual([running, t], [[6, 8], 8])
    // (a receipt never submitted fails with ReceiptNotFound, ticket 32)
    const ghost = yield* Effect.exit(Effect.flatMap(Invocation.attach(Counter)({ actor: Actor.idOf(c), method: "next", handle: "c-never" } as never), (call) => call as Effect.Effect<number, unknown>))
    assert.ok(Exit.isFailure(ghost) && Option.getOrUndefined(Exit.findErrorOption(ghost)) instanceof Invocation.ReceiptNotFound, "a receipt never submitted fails with ReceiptNotFound")
  }).pipe(Effect.provide(client))
  ok("HR2 Http.provider: create, submit and attach (streams too), calls that receive, a receipt that receives, a function that receives")

  // HR3. Over a real HTTP server and Node's fetch: what a caller sends goes while the answer streams back (each element
  // sent only once the one before has come back), so the request's body and the answer's flow both ways at once.
  const node = createServer((req, res) => {
    const request = new Request(`http://localhost${req.url}`, { method: req.method, headers: req.headers as Record<string, string>,
      ...(req.method === "POST" ? { body: Readable.toWeb(req) as ReadableStream, duplex: "half" } : {}) } as RequestInit)
    void handle(request).then(async (response) => {
      res.writeHead(response.status, Object.fromEntries(response.headers))
      if (response.body) for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) res.write(chunk)
      res.end()
    })
  })
  yield* Effect.promise(() => new Promise<void>((resolve) => node.listen(0, "127.0.0.1", resolve)))
  const port = (node.address() as AddressInfo).port
  const real = ShemProvider.remote({ actors: [Counter] }).pipe(Layer.provideMerge(Http.provider(`http://127.0.0.1:${port}`)))
  const heard = yield* Effect.gen(function* () {
    const c = yield* Actor.create(Counter)({ start: 0 })
    const back: Array<number> = []
    const gates = [yield* Deferred.make<void>(), yield* Deferred.make<void>()]
    // (the second element waits for the first's echo, the end for the second's)
    const source = Ch.fromEffect(Effect.succeed(1)).pipe(Ch.concatWith(() => Ch.fromEffect(Effect.as(Deferred.await(gates[0]!), 2))),
      Ch.concatWith(() => Ch.fromEffect(Effect.as(Deferred.await(gates[1]!), 0))))
    const sum = yield* Effect.timeout(Ch.runForEach(Ch.pipeTo(source, c.feed({ scale: 100 })), (x: number) => Effect.suspend(() => { back.push(x); return Deferred.succeed(gates[back.length - 1]!, undefined) })), "10 seconds")
    return { back, sum }
  }).pipe(Effect.provide(real))
  node.closeAllConnections()
  node.close()
  assert.deepEqual(heard, { back: [100, 200], sum: 3 })
  ok("HR3 over a real HTTP server and Node's fetch, a call that receives streams both ways at once")
})
await Effect.runPromise(Effect.scoped(program))
process.exit(0)
