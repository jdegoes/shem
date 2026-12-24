// Tickets 15 and 18: the ShemHttp router serves the rest of the client API as Http.handler does (code/shem/test/http-receipts.ts,
// whose checks these are, against the router): creation (`POST /<actor>`), receipts (`POST .../<method>/receipts`, then
// `.../receipts/<handle>`, answered as the call, any number of times, a receipt of a method that receives sent its
// elements), methods that receive (an NDJSON body), and functions (`/fn/<name>`), by hand and through Http.provider; and a
// re-attached caller, or a function's caller, that goes away interrupts the invocation. Run by test.sh: node scripts/http-receipts.mjs <run>.
// Prints `ok - <name>` or `not ok - <name>: ...` for each; exits non-zero on any failure.
import { need } from "./env.mjs"
import assert from "node:assert/strict"
import { Cause, Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { execFileSync } from "node:child_process"
import { Actor, Fn, Http, Idempotency, Invocation, ShemProvider } from "shem"

const run = Number(process.argv[2])
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const Counter = Actor.define("hrcounter", {
  make: { start: Schema.Number },
  methods: {
    next: { result: Schema.Number },
    count: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String },
    feed: { argument: { scale: Schema.Number }, receives: Schema.Number, emits: Schema.Number, result: Schema.Number },
    sum: { receives: Schema.Number, result: Schema.Number },
    hang: { result: Schema.Number },
    open: { result: Schema.Number }
  }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const post = async (path, body, headers = {}) => {
  const r = await fetch(`${base}${path}`, { method: "POST", headers, ...(body === undefined ? {} : { body }) })
  return { status: r.status, text: await r.text() }
}
const ndjson = { "content-type": "application/x-ndjson" }

// HR1, by hand (as code/shem/test/http-receipts.ts checks Http.handler)
await check("router-hr1-routes", async () => {
  const made = await post("/hrcounter", JSON.stringify({ start: 7 }))
  assert.equal(made.status, 200, `create: ${made.text}`)
  const key = JSON.parse(made.text).key
  assert.ok(key.startsWith("create:"), `a created actor's key: ${made.text}`)
  const k = encodeURIComponent(key)
  assert.deepEqual(await post(`/hrcounter/${k}/next`), { status: 200, text: "8" })
  assert.equal((await post(`/nosuch${run}`, "{}")).status, 404)
  assert.equal((await post("/hrcounter", JSON.stringify({ start: "seven" }))).status, 400)
  const submitted = await post(`/hrcounter/${k}/next/receipts`, undefined, { "idempotency-key": `hr1-${run}` })
  assert.equal(submitted.status, 202, `submit: ${submitted.text}`)
  const receipt = JSON.parse(submitted.text)
  assert.deepEqual([receipt.actor, receipt.method], [{ actor: "hrcounter", key }, "next"])
  const h = encodeURIComponent(receipt.handle)
  assert.deepEqual(await post(`/hrcounter/${k}/next/receipts/${h}`), { status: 200, text: "9" })
  // (attached twice: the same end)
  assert.deepEqual(await post(`/hrcounter/${k}/next/receipts/${h}`), { status: 200, text: "9" })
  // (a handle never submitted is not found, 404 tagged ReceiptNotFound, as Http.handler answers, ticket 32; a receipt's
  // call takes no argument; a receipt of another method is none)
  const never = await post(`/hrcounter/${k}/next/receipts/never-${run}`)
  assert.deepEqual([never.status, JSON.parse(never.text)], [404, { error: { _tag: "ReceiptNotFound", actor: { actor: "hrcounter", key }, method: "next", handle: `never-${run}` } }])
  assert.equal((await post(`/hrcounter/${k}/count/receipts/never-${run}`)).status, 404)
  assert.equal((await post(`/hrcounter/${k}/next/receipts/${h}`, "{}")).status, 400)
  assert.equal((await post(`/hrcounter/${k}/open/receipts/${h}`)).status, 404)
  assert.equal((await post(`/hrcounter/${k}/next/other`)).status, 404)
  const streamed = JSON.parse((await post(`/hrcounter/${k}/count/receipts`, JSON.stringify({ to: 2 }))).text)
  assert.equal((await post(`/hrcounter/${k}/count/receipts/${encodeURIComponent(streamed.handle)}`)).text, '{"element":1}\n{"element":2}\n{"result":"done"}\n')
  assert.equal((await post(`/hrcounter/${k}/feed`, '{"argument":{"scale":3}}\n{"element":1}\n{"element":2}\n{"element":0}\n', ndjson)).text, '{"element":3}\n{"element":6}\n{"result":3}\n')
  assert.equal((await post(`/hrcounter/${k}/sum`, '{"element":4}\n{"element":5}\n{"element":0}\n', ndjson)).text, '{"result":9}\n')
  // (a receipt of a method that receives: element lines only)
  const fr = JSON.parse((await post(`/hrcounter/${k}/feed/receipts`, JSON.stringify({ scale: 5 }))).text)
  assert.equal((await post(`/hrcounter/${k}/feed/receipts/${encodeURIComponent(fr.handle)}`, '{"element":1}\n{"element":0}\n', ndjson)).text, '{"element":5}\n{"result":1}\n')
})

// HR2: Http.provider over the router, the ordinary client API
const client = ShemProvider.remote({ actors: [Counter] }).pipe(Layer.provideMerge(Http.provider(base)))
const go = (effect) => Effect.runPromise(Effect.provide(effect, client))
await check("router-hr2-provider", () => go(Effect.gen(function* () {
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
  // a receipt of a method that receives: what the re-attached caller pipes in goes to the invocation
  const rf = yield* c.feed.submit({ scale: 2 })
  const refed = []
  const resum = yield* Effect.flatMap(Invocation.attach(Counter)(rf), (call) => Ch.runForEach(Ch.pipeTo(Ch.fromIterable([4, 5, 0]), call), (x) => Effect.sync(() => { refed.push(x) })))
  assert.deepEqual([refed, resum], [[8, 10], 9])
  // (a receipt never submitted fails with ReceiptNotFound, ticket 32)
  const ghost = yield* Effect.exit(Effect.flatMap(Invocation.attach(Counter)({ actor: Actor.idOf(c), method: "next", handle: `c-never-${run}` }), (call) => call))
  assert.ok(Exit.isFailure(ghost) && Cause.squash(ghost.cause) instanceof Invocation.ReceiptNotFound, `a receipt never submitted fails with ReceiptNotFound: ${String(ghost)}`)
})))

// a submitted invocation runs on with no caller; a re-attached caller that goes away interrupts it (as on memory): its
// router, admitted to the record by the actor (Invariant Q, step 2d), is watched by the actor every `ROUTER_SWEEP`
// (500 ms) from its own timers, its lease read every `LEASE_EVERY` looks, so within 15 s, the bound below, its lease
// (`CALLER_LEASE`, 10 s) and a look's pace past it. The `no-record-router-watch` mutant (the actor's `look` watches no
// router) leaves it open)
await check("router-receipt-interrupt", () => go(Effect.gen(function* () {
  const c = yield* Actor.create(Counter)({ start: 0 })
  const r = yield* c.hang.submit()
  yield* Effect.promise(() => sleep(5000))
  assert.equal(yield* c.open(), 1, "a submitted invocation with no caller was interrupted")
  const exit = yield* Effect.exit(Effect.timeout(Effect.flatMap(Invocation.attach(Counter)(r), (call) => call), "1 second"))
  assert.ok(Exit.isFailure(exit), "the re-attached call ended")
  let open = -1
  for (let i = 0; i < 15 && open !== 0; i++) { yield* Effect.promise(() => sleep(1000)); open = yield* c.open() }
  assert.equal(open, 0, `${open} still open 15 s after the re-attached caller went away`)
})))
// Ticket 20: the invocation an interrupted attach interrupted ends interrupted, and its receipt keeps that end, so every
// later attach ends interrupted at once (as on memory); before the fix the record never got an end, and a later attach
// waited for ever
await check("router-receipt-reattach-interrupted", () => go(Effect.gen(function* () {
  const c = yield* Actor.create(Counter)({ start: 0 })
  const r = yield* c.hang.submit()
  const first = yield* Effect.exit(Effect.timeout(Effect.flatMap(Invocation.attach(Counter)(r), (call) => call), "2 seconds"))
  assert.ok(Exit.isFailure(first) && !Exit.hasInterrupts(first), "the first attach timed out")
  let open = -1
  for (let i = 0; i < 15 && open !== 0; i++) { yield* Effect.promise(() => sleep(1000)); open = yield* c.open() }
  assert.equal(open, 0, "the invocation was not interrupted")
  for (const n of [1, 2]) {
    const started = Date.now()
    const again = yield* Effect.exit(Effect.timeout(Effect.flatMap(Invocation.attach(Counter)(r), (call) => call), "30 seconds"))
    assert.ok(Exit.isFailure(again) && Exit.hasInterrupts(again), `attach ${n} after the interruption did not end interrupted (${Date.now() - started} ms): ${again}`)
    assert.ok(Date.now() - started < 10000, `attach ${n} took ${Date.now() - started} ms`)
  }
})))
// Ticket 18: functions at /fn/<name>, as Http.handler serves them (code/shem/test/http-receipts.ts's `/fn/` checks): a
// function that receives (its body NDJSON, read as it arrives) and streams back, by hand and through Http.provider; a
// name it does not serve is 404, an argument its Schema refuses 400; the caller's idempotency key is the call's; and a
// caller that goes away interrupts the call. Each failed before: the router served no /fn/ route.
const Total = Fn.define("hrtotal", { argument: { start: Schema.Number }, receives: Schema.Number, emits: Schema.Number, result: Schema.Number })
const KeyOf = Fn.define("keyof", { result: Schema.String })
await check("router-fn-routes", async () => {
  assert.equal((await post("/fn/hrtotal", '{"argument":{"start":10}}\n{"element":1}\n{"element":2}\n{"element":0}\n', ndjson)).text, '{"element":11}\n{"element":13}\n{"result":13}\n')
  assert.equal((await post(`/fn/nosuch${run}`, "{}")).status, 404)
  assert.equal((await post("/fn/hrtotal", '{"argument":{"start":"ten"}}\n', ndjson)).status, 400)
  const keyed = await post("/fn/keyof", undefined, { "idempotency-key": `fk-${run}` })
  assert.deepEqual(keyed, { status: 200, text: JSON.stringify(`fk-${run}`) })
  const fresh = await post("/fn/keyof")
  assert.equal(fresh.status, 200, fresh.text)
  assert.ok(![`"none"`, JSON.stringify(`fk-${run}`)].includes(fresh.text), `a call without a key read ${fresh.text}`)
})
await check("router-fn-provider", () => Effect.runPromise(Effect.provide(Effect.gen(function* () {
  const running = []
  const t = yield* Ch.runForEach(Ch.pipeTo(Ch.fromIterable([1, 2, 0]), Fn.client(Total)({ start: 5 })), (x) => Effect.sync(() => { running.push(x) }))
  assert.deepEqual([running, t], [[6, 8], 8])
  assert.equal(yield* Idempotency.withIdempotencyKey(Fn.client(KeyOf)(), `fp-${run}`), `fp-${run}`)
}), ShemProvider.remote({ functions: [Total, KeyOf] }).pipe(Layer.provideMerge(Http.provider(base))))))
/** What `fnhang`'s runs reported to `TriggerLog(<tag>)`. */
const logOf = (tag) => {
  const out = execFileSync("golem", ["agent", "invoke", "-L", "--format", "json", `TriggerLog("${tag}")`, "list"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  const line = out.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  if (line === undefined) throw new Error(`no result in: ${out.slice(0, 300)}`)
  return JSON.parse(JSON.parse(line).resultJson.value.value)
}
await check("router-fn-interrupt", async () => {
  const tag = `fnhang-${run}`
  const controller = new AbortController()
  const call = fetch(`${base}/fn/fnhang`, { method: "POST", body: JSON.stringify({ run: tag }), signal: controller.signal }).catch(() => undefined)
  let es = []
  for (let i = 0; i < 20 && es.length === 0; i++) { await sleep(500); es = logOf(tag) }
  if (es.length === 0) throw new Error("the call did not start")
  controller.abort()
  await call
  for (let i = 0; i < 20 && !es.some((e) => e.interrupted); i++) { await sleep(1000); es = logOf(tag) }
  if (!es.some((e) => e.interrupted)) throw new Error(`the call was not interrupted 20 s after its caller went away: ${JSON.stringify(es)}`)
})
process.exit(failed ? 1 : 0)
