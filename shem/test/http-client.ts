/**
 * Http.provider: Effect code calling actors hosted elsewhere, through the
 * ordinary client API, over an Http.handler endpoint (here in-process: its
 * fetch is the handler).
 */
import assert from "node:assert/strict"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Http, Idempotency, ShemProvider, Method } from "../src/shem/index.js"
import { guardUnfinished } from "./unfinished.js"

// (a check left waiting on what never comes fails by name: test/unfinished.ts, ticket 295)
guardUnfinished("http-client")

const ok = (name: string) => console.log(`ok - ${name}`)

const Counter = Actor.define("counter", {
  make: { start: Schema.Number },
  methods: { next: { result: Schema.Number }, add: { argument: { by: Schema.Number } }, fail: { error: Schema.Literal("nope") }, at: { argument: { when: Schema.Date }, result: Schema.Date } }
})
const counter = Actor.implement(Counter)({
  state: Schema.Number, methods: {
    next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }),
    add: ({ state, argument }) => ({ state: state + argument.by }),
    fail: ({ fail }) => [fail("nope")],
    at: ({ argument, succeed }) => [succeed(new Date(argument.when.getTime() + 1))]
  },
  on: { start: ({ argument: { start } }) => ({ state: start }) }
})
const Ticker = Actor.define("ticker", { methods: { count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String }, hang: { result: Schema.Number }, drip: { emits: Schema.Number }, open: { result: Schema.Number } } })
const ticker = Actor.implement(Ticker)({
  methods: {
    count: Method.implement(Ticker.methods.count)({ on: { start: ({ argument: state, emit, succeed }) => [...Array.from({ length: state.to }, (_, i) => emit(i + 1)), succeed("done")] } }),
    hang: Method.implement(Ticker.methods.hang)({}),
    drip: Method.implement(Ticker.methods.drip)({ on: { start: ({ emit }) => [emit(1)] } }),   // never ends
    open: ({ serving, succeed }) => [succeed(Object.keys(serving.hang).length + Object.keys(serving.drip).length)]
  }
})
const Price = Fn.define("price", { argument: { item: Schema.String }, result: Schema.Number, error: Schema.Literal("unknown item") })
const price = Fn.implement(Price)(({ item }) => item === "tea" ? Effect.succeed(3) : Effect.fail("unknown item" as const))
const Upto = Fn.define("upto", { argument: { to: Schema.Number }, emits: Schema.Number })
const upto = Fn.implement(Upto)(({ to }) => Ch.fromIterable(Array.from({ length: to }, (_, i) => i + 1)))
const keys: Array<string | null> = []

const program = Effect.gen(function* () {
  // the server: an application served by Http.handler
  // (its Layer built in this program's scope, so the server lives as long as the program)
  const handle = yield* Effect.provide(Http.handler(Counter, Ticker), yield* Layer.build(Layer.mergeAll(ShemProvider.host(counter), ShemProvider.host(ticker)).pipe(Layer.provideMerge(ShemProvider.memory))))
  const fetchIt: typeof fetch = (input, init) => { const r = new Request(input as string, init); keys.push(r.headers.get("idempotency-key")); return handle(r) }
  // the client: another program, with the remote endpoint as its provider
  const client = ShemProvider.remote({ actors: [Counter, Ticker] }).pipe(Layer.provideMerge(Http.provider("http://shem.test/", { fetch: fetchIt })))
  yield* Effect.gen(function* () {
    const c = Actor.client(Counter)({ start: 10 })
    assert.equal(yield* c.next(), 11)
    yield* c.add({ by: 5 })
    assert.equal(yield* c.next(), 17)
    assert.equal(yield* Effect.flip(c.fail()), "nope")
    assert.equal((yield* c.at({ when: new Date(0) })).getTime(), 1)            // Dates through the Schemas
    const t = Actor.client(Ticker)()
    assert.deepEqual(Array.from(yield* Ch.runCollect(t.count({ to: 3 }))), [1, 2, 3])
    yield* c.next().pipe(Idempotency.withIdempotencyKey("k-7"))
    assert.equal(keys[keys.length - 1], "k-7")
    yield* c.add.trigger({ by: 100 })
    let v = 0
    for (let i = 0; i < 50 && v < 100; i++) { v = yield* c.next(); yield* Effect.sleep(5) }
    assert.ok(v > 100)
    // interrupting a call aborts its request, which interrupts the invocation
    yield* Effect.exit(Effect.timeout(t.hang(), "30 millis"))
    yield* Effect.sleep(20)
    assert.equal(yield* t.open(), 0)
    // ...and so does interrupting a stream
    yield* Effect.exit(Effect.timeout(Ch.runCollect(t.drip()), "30 millis"))
    yield* Effect.sleep(20)
    assert.equal(yield* t.open(), 0)
    // a method name from Object.prototype is not a method
    assert.equal((yield* Effect.promise(() => handle(new Request("http://x/ticker/arg%3A/constructor", { method: "POST" })))).status, 404)
    // it creates actors through the endpoint (ticket 5: it could not), and calls them by the key it answered
    const made = yield* Actor.create(Counter)({ start: 40 })
    assert.equal(yield* made.next(), 41)
    assert.ok(Actor.idOf(made).key.startsWith("create:"), "a created actor's key")
  }).pipe(Effect.provide(client))
  ok("HC1 Http.provider: calls, errors, Dates, streams, keys, triggers and interruption over an Http.handler endpoint")

  // HC2. A verified endpoint, reached by a provider that signs; null is no argument; a 200 that is
  // not NDJSON is a defect that says so.
  const signing = { header: "x-signature", secret: "s", prefix: "sha256=" }
  const verified = Http.verified(Http.hmacSha256(signing))(handle)
  const signedClient = ShemProvider.remote({ actors: [Counter] }).pipe(Layer.provideMerge(
    Http.provider("http://shem.test", { fetch: (i, init) => verified(new Request(i as string, init)), headers: Http.signHmacSha256(signing) })))
  assert.equal(yield* Actor.client(Counter)({ start: 50 }).next().pipe(Effect.provide(signedClient)), 51)
  assert.equal((yield* Effect.promise(() => handle(new Request("http://x/counter/arg%3A%7B%22start%22%3A50%7D/next", { method: "POST", body: "null" })))).status, 200)
  const htmlClient = ShemProvider.remote({ actors: [Ticker] }).pipe(Layer.provideMerge(
    Http.provider("http://shem.test", { fetch: async () => new Response("<html>ok</html>", { status: 200 }) })))
  const bad = yield* Effect.exit(Ch.runCollect(Actor.client(Ticker)().count({ to: 1 })).pipe(Effect.provide(htmlClient)))
  assert.ok(Exit.isFailure(bad) && String(bad.cause).includes("not NDJSON"))
  assert.throws(() => Http.hmacSha256({ header: "x", secret: "" }), /secret is empty/)
  ok("HC2 a signed provider reaches a verified endpoint; null is no argument; a stream that is not NDJSON says so")

  // HC3. A handler under a prefix; a streaming call with an idempotency key of its own.
  const api = Http.mounted("/api")(handle)
  assert.equal((yield* Effect.promise(() => api(new Request("http://x/api/counter/arg%3A%7B%22start%22%3A0%7D/next", { method: "POST" })))).status, 200)
  assert.equal((yield* Effect.promise(() => api(new Request("http://x/hooks/counter/arg%3A/next", { method: "POST" })))).status, 404)
  const mountedClient = ShemProvider.remote({ actors: [Ticker] }).pipe(Layer.provideMerge(
    Http.provider("http://shem.test/api", { fetch: (i, init) => { const r = new Request(i as string, init); keys.push(r.headers.get("idempotency-key")); return api(r) } })))
  const ticks = yield* Ch.runCollect(Actor.client(Ticker)().count({ to: 2 }).pipe(Idempotency.withIdempotencyKey("s-1"))).pipe(Effect.provide(mountedClient))
  assert.deepEqual([Array.from(ticks), keys[keys.length - 1]], [[1, 2], "s-1"])
  ok("HC3 a handler mounted under a prefix; a streaming call carries its idempotency key")

  // HC4. Functions over HTTP: served at /fn/<name>, called through remote({ functions }) and Http.provider.
  const fnHandle = yield* Effect.provide(Http.handler(Price, Upto), yield* Layer.build(Layer.mergeAll(price, upto, ShemProvider.memory)))
  const fnClient = ShemProvider.remote({ functions: [Price, Upto] }).pipe(Layer.provideMerge(
    Http.provider("http://shem.test", { fetch: (i, init) => fnHandle(new Request(i as string, init)) })))
  const [tea, gold, counted] = yield* Effect.gen(function* () {
    const p = Fn.client(Price)
    const u = Fn.client(Upto)
    return [yield* p({ item: "tea" }), yield* Effect.flip(p({ item: "gold" })), Array.from(yield* Ch.runCollect(u({ to: 3 })))]
  }).pipe(Effect.provide(fnClient))
  assert.deepEqual([tea, gold, counted], [3, "unknown item", [1, 2, 3]])
  assert.equal((yield* Effect.promise(() => fnHandle(new Request("http://x/fn/nope", { method: "POST" })))).status, 404)
  ok("HC4 functions over HTTP: served at /fn/<name>, called through remote and Http.provider, streams included")
})
Effect.runPromise(Effect.scoped(program)).then(() => process.exit(0), (e) => { console.error(e); process.exit(1) })
