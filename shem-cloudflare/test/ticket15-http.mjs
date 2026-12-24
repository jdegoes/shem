// Ticket 15, on Miniflare: the Worker serves the rest of the client API on Http.handler's routes and wire, so
// `Http.provider` pointed at it passes the same checks as against Http.handler (shem/test/http-receipts.ts): creation
// (`POST /<actor>`), submission (`.../<method>/receipts`), re-attachment (`.../receipts/<handle>`), and methods that
// receive (their body NDJSON: `{"argument": ...}`, then `{"element": ...}` lines). A submitted invocation's record is
// kept in its actor's object, written with the actor's snapshot, so it outlives an eviction. (The Worker knew only
// three-part paths and refused a method that receives with 400.)
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { Cause, Deferred, Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Http, Invocation, ShemProvider } from "shem"
import { tempDir } from "./temp.mjs"

const definitions = `
export const Counter = Actor.define("hrcounter", {
  make: { start: Schema.Number },
  methods: {
    next: { result: Schema.Number },
    count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String },
    feed: { argument: { scale: Schema.Number }, receives: Schema.Number, emits: Schema.Number, result: Schema.Number },
    sum: { receives: Schema.Number, result: Schema.Number },
    slow: { argument: { millis: Schema.Number }, result: Schema.String }
  }
})
`
const source = `
import { Effect, Schema } from "effect"
import { Actor, Method, Timer, Call } from "shem"
import { host } from "./shem-cloudflare.js"
${definitions}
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
    }),
    slow: Method.implement(Counter.methods.slow)({
      calls: { timer: Call.one(Timer.Sleep) },
      on: { start: ({ argument, request }) => [request.timer({ millis: argument.millis })], response: { timer: ({ succeed }) => [succeed("slept")] } }
    })
  }
})
const hosted = host({ actors: [counter] })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(state, env); this.cut = state }
  async fetch(request) {
    if (new URL(request.url).pathname === "/evict") { this.cut.abort("evicted"); return new Response("evicted") }
    return super.fetch(request)
  }
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    // /drive/<rest>: the real Worker, given a request whose signal this test aborts once the answer has begun, as the
    // platform does when a client goes away (Miniflare's local server does not notice a disconnect; see ticket4-abort)
    if (url.pathname.startsWith("/drive/")) {
      const ac = new AbortController()
      const inner = new Request("http://shem/" + url.pathname.slice("/drive/".length), { method: "POST", body: await request.text(), signal: ac.signal })
      setTimeout(() => ac.abort(), 300)
      try { const r = await hosted.worker.fetch(inner, env); await r.text(); return new Response("answered") } catch { return new Response("aborted") }
    }
    if (url.pathname.startsWith("/evict/")) {
      try { await env.SHEM.get(env.SHEM.idFromName(decodeURIComponent(url.pathname.slice("/evict/".length)))).fetch("https://shem/evict", { method: "POST", body: "{}" }) } catch {}
      return new Response("evicted")
    }
    return hosted.worker.fetch(request, env)
  }
}
`
const Counter = Actor.define("hrcounter", {
  make: { start: Schema.Number },
  methods: {
    next: { result: Schema.Number },
    count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String },
    feed: { argument: { scale: Schema.Number }, receives: Schema.Number, emits: Schema.Number, result: Schema.Number },
    sum: { receives: Schema.Number, result: Schema.Number },
    slow: { argument: { millis: Schema.Number }, result: Schema.String }
  }
})
const dir = tempDir(join(tmpdir(), "shem-cf-t15-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const post = async (path, body, headers = {}) => {
  const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", headers, signal: AbortSignal.timeout(10000), ...(body === undefined ? {} : { body }) })
  return { status: r.status, text: await r.text() }
}
const saved = console.error
try {
  console.error = () => {}
  await check("T15-CF1 the Worker serves creation, submission, re-attachment, and methods that receive (NDJSON in), as Http.handler does", async () => {
    const made = await post("/hrcounter", JSON.stringify({ start: 7 }))
    assert.equal(made.status, 200, made.text)
    const key = JSON.parse(made.text).key
    assert.ok(key.startsWith("create:"), `a created actor's key: ${made.text}`)
    const k = encodeURIComponent(key)
    assert.deepEqual(await post(`/hrcounter/${k}/next`), { status: 200, text: "8" })
    assert.equal((await post("/nosuch", "{}")).status, 404)
    assert.equal((await post("/hrcounter", JSON.stringify({ start: "seven" }))).status, 400)
    assert.equal((await post(`/hrcounter/${encodeURIComponent("create:never")}/next/receipts`)).status, 404)
    const submitted = await post(`/hrcounter/${k}/next/receipts`, undefined, { "idempotency-key": "hr1" })
    assert.equal(submitted.status, 202, submitted.text)
    const receipt = JSON.parse(submitted.text)
    assert.deepEqual([receipt.actor, receipt.method], [{ actor: "hrcounter", key }, "next"])
    assert.deepEqual(await post(`/hrcounter/${k}/next/receipts/${encodeURIComponent(receipt.handle)}`), { status: 200, text: "9" })
    // (attached twice: the same end)
    assert.deepEqual(await post(`/hrcounter/${k}/next/receipts/${encodeURIComponent(receipt.handle)}`), { status: 200, text: "9" })
    // (a handle never submitted is not found, 404 tagged ReceiptNotFound, as on memory, ticket 32; another method's
    // receipt too; a receipt's call takes no argument)
    const never = await post(`/hrcounter/${k}/next/receipts/never`)
    assert.deepEqual([never.status, JSON.parse(never.text)], [404, { error: { _tag: "ReceiptNotFound", actor: { actor: "hrcounter", key }, method: "next", handle: "never" } }])
    assert.equal((await post(`/hrcounter/${k}/slow/receipts/${encodeURIComponent(receipt.handle)}`)).status, 404)
    assert.equal((await post(`/hrcounter/${k}/count/receipts/never`)).status, 404)
    assert.equal((await post(`/hrcounter/${k}/next/receipts/${encodeURIComponent(receipt.handle)}`, "{}")).status, 400)
    assert.equal((await post(`/hrcounter/${k}/next/other`)).status, 404)
    const streamed = JSON.parse((await post(`/hrcounter/${k}/count/receipts`, JSON.stringify({ to: 2 }))).text)
    assert.equal((await post(`/hrcounter/${k}/count/receipts/${encodeURIComponent(streamed.handle)}`)).text, '{"element":1}\n{"element":2}\n{"result":"done"}\n')
    assert.equal((await post(`/hrcounter/${k}/feed`, '{"argument":{"scale":3}}\n{"element":1}\n{"element":2}\n{"element":0}\n')).text, '{"element":3}\n{"element":6}\n{"result":3}\n')
    assert.equal((await post(`/hrcounter/${k}/sum`, '{"element":4}\n{"element":5}\n{"element":0}\n')).text, '{"result":9}\n')
    assert.equal((await post(`/hrcounter/${k}/feed`, '{"argument":{"scale":3}}\n{"element":"x"}\n')).text, '{"defect":"element 1 sent does not match the method\'s Schema"}\n')
    // (the Worker's own form still refuses a method that receives: one JSON request cannot carry its elements)
    assert.equal((await post("/call", JSON.stringify({ actor: "hrcounter", key, method: "sum" }))).status, 400)
  })

  const client = ShemProvider.remote({ actors: [Counter] }).pipe(Layer.provideMerge(
    Http.provider("http://shem", { fetch: (url, init) => mf.dispatchFetch(url, init) })))
  await check("T15-CF2 Http.provider over the Worker: create, submit and attach (streams too), calls that receive, a receipt that receives", () => Effect.runPromise(Effect.gen(function* () {
    const c = yield* Actor.create(Counter)({ start: 100 })
    assert.equal(yield* c.next(), 101)
    const r = yield* c.next.submit()
    assert.equal(yield* Effect.flatMap(Invocation.attach(Counter)(r), (call) => call), 102)
    const rs = yield* c.count.submit({ to: 3 })
    assert.deepEqual(Array.from(yield* Effect.flatMap(Invocation.attach(Counter)(rs), (call) => Ch.runCollect(call))), [1, 2, 3])
    const fed = []
    const sum = yield* Ch.runForEach(Ch.pipeTo(Ch.fromIterable([1, 2, 3, 0]), c.feed({ scale: 10 })), (x) => Effect.sync(() => { fed.push(x) }))
    assert.deepEqual([fed, sum], [[10, 20, 30], 6])
    assert.equal(yield* Ch.runDrain(Ch.pipeTo(Ch.fromIterable([7, 8, 0]), c.sum())), 15)
    const rf = yield* c.feed.submit({ scale: 2 })
    const refed = []
    const resum = yield* Effect.flatMap(Invocation.attach(Counter)(rf), (call) => Ch.runForEach(Ch.pipeTo(Ch.fromIterable([4, 5, 0]), call), (x) => Effect.sync(() => { refed.push(x) })))
    assert.deepEqual([refed, resum], [[8, 10], 9])
    const ghost = yield* Effect.exit(Effect.flatMap(Invocation.attach(Counter)({ actor: Actor.idOf(c), method: "next", handle: "c-never" }), (call) => call))
    assert.ok(Exit.isFailure(ghost) && Cause.squash(ghost.cause) instanceof Invocation.ReceiptNotFound, `a receipt never submitted fails with ReceiptNotFound: ${String(ghost)}`)
  }).pipe(Effect.provide(client))))

  await check("T15-CF3 a call that receives streams both ways at once through the Worker (each element sent once the one before has come back)", () => Effect.runPromise(Effect.gen(function* () {
    const c = yield* Actor.create(Counter)({ start: 0 })
    const back = []
    const gates = [yield* Deferred.make(), yield* Deferred.make()]
    const source = Ch.fromEffect(Effect.succeed(1)).pipe(Ch.concatWith(() => Ch.fromEffect(Effect.as(Deferred.await(gates[0]), 2))),
      Ch.concatWith(() => Ch.fromEffect(Effect.as(Deferred.await(gates[1]), 0))))
    const sum = yield* Effect.timeout(Ch.runForEach(Ch.pipeTo(source, c.feed({ scale: 100 })), (x) => Effect.suspend(() => { back.push(x); return Deferred.succeed(gates[back.length - 1], undefined) })), "10 seconds")
    assert.deepEqual({ back, sum }, { back: [100, 200], sum: 3 })
  }).pipe(Effect.provide(client))))

  await check("T15-CF4 a submitted invocation's outcome outlives an eviction of its actor's object, before and after it ends", () => Effect.runPromise(Effect.gen(function* () {
    const c = yield* Actor.create(Counter)({ start: 0 })
    const name = `hrcounter/${Actor.idOf(c).key}`
    const evict = Effect.promise(() => mf.dispatchFetch(`http://shem/evict/${encodeURIComponent(name)}`, { method: "POST" }))
    // ended, then evicted: its end is still there
    const done = yield* c.next.submit()
    yield* Effect.sleep(200)
    yield* evict
    assert.equal(yield* Effect.flatMap(Invocation.attach(Counter)(done), (call) => call), 1)
    // still running (a timer), evicted: it ends, and its end reaches the receipt
    const running = yield* c.slow.submit({ millis: 600 })
    yield* evict
    assert.equal(yield* Effect.timeout(Effect.flatMap(Invocation.attach(Counter)(running), (call) => call), "10 seconds"), "slept")
  }).pipe(Effect.provide(client))))

  await check("T15-CF5 a re-attached caller going away interrupts the invocation, and every later attachment ends interrupted at once, as on memory", () => Effect.runPromise(Effect.gen(function* () {
    const c = yield* Actor.create(Counter)({ start: 0 })
    const r = yield* c.slow.submit({ millis: 800 })
    // (the re-attachment's request aborted once its answer has begun, 300 ms in)
    const how = yield* Effect.promise(async () => (await mf.dispatchFetch(`http://shem/drive/hrcounter/${encodeURIComponent(r.actor.key)}/slow/receipts/${encodeURIComponent(r.handle)}`, { method: "POST" })).text())
    assert.ok(how === "answered" || how === "aborted", how)
    // attached again: the invocation ended interrupted, and its record keeps that end, so every later attachment ends
    // interrupted at once, never "slept", as on memory (ticket 20: the record kept no end, and a re-attachment waited)
    for (let i = 0; i < 2; i++) {
      const again = yield* Effect.exit(Effect.timeout(Effect.flatMap(Invocation.attach(Counter)(r), (call) => call), "2 seconds"))
      assert.ok(Exit.isFailure(again) && Exit.hasInterrupts(again), `a re-attachment did not end interrupted at once: ${String(again)}`)
    }
  }).pipe(Effect.provide(client))))
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
