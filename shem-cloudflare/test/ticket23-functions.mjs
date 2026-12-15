// Tickets 23 and 21 (the Worker's part), on Miniflare: the Worker serves functions at `POST /fn/<name>` as
// `Http.handler` does (shem/test/http-receipts.ts and http-trigger-at.ts): calls, errors, streams, functions that
// receive (NDJSON in, both ways at once), idempotency keys and interruption, by hand and through `Http.provider`; each
// call runs in a function object of its own. A call sent with `Prefer: respond-async` and `Trigger-At` is kept by a
// function object (its storage and alarm) and answered 202, so `Fn.client(F).triggerAt` through `Http.provider` runs
// at its time with its key after its caller has gone, and after a restart of the runtime; a time that is none, a
// function that streams and an argument that does not decode are 400. (The Worker ran `Http.handler` with the actors'
// definitions only: every `/fn/` route was 404, so `Http.provider` could call no function, and its triggerAt failed.)
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { Cause, Deferred, Effect, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Fn, Http, Idempotency, ShemProvider } from "shem"
import { tempDir } from "./temp.mjs"

// the functions, on both sides (the Worker's implementations; the caller's definitions)
const definitions = `
const Total = Fn.define("total23cf", { argument: { start: Schema.Number }, receives: Schema.Number, emits: Schema.Number, result: Schema.Number })
const Keyed = Fn.define("keyed23cf", { argument: { tag: Schema.String }, result: Schema.String })
const Ticks = Fn.define("ticks23cf", { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String })
const Fails = Fn.define("fails23cf", { argument: Schema.String, result: Schema.String, error: Schema.String })
const Slow = Fn.define("slow23cf", { argument: { id: Schema.String, millis: Schema.Number }, result: Schema.String })
const Note = Fn.define("note23cf", { argument: { n: Schema.Number }, result: Schema.Number })
const Drip = Fn.define("drip23cf", { argument: { id: Schema.String, n: Schema.Number, millis: Schema.Number }, emits: Schema.Number, result: Schema.String })
`
const source = `
import { Cause, Effect, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Idempotency } from "shem"
import { host } from "./shem-cloudflare.js"
${definitions}
// (what each run did, in the isolate every object shares on Miniflare)
const record = (r) => { (globalThis.__runs23 ??= []).push(r); return r }
// (a running total of what it is sent, from start, each emitted; 0 ends it with the total)
const total = Fn.implement(Total)(({ start }) => Ch.fromTransform((input) => Effect.sync(() => {
  let sum = start
  return Effect.flatMap(Effect.orDie(input), (n) => n === 0 ? Cause.done(sum) : Effect.sync(() => { sum += n; return sum }))
})))
const keyed = Fn.implement(Keyed)(({ tag }) => Effect.map(Effect.service(Idempotency.IdempotencyKey), (k) => tag + ":" + k))
const ticks = Fn.implement(Ticks)(({ to }) => Ch.fromIterable((function* () { for (let i = 1; i <= to; i++) yield i; return "done" })()))
const fails = Fn.implement(Fails)((s) => Effect.fail("no " + s))
const slow = Fn.implement(Slow)(({ id, millis }) => Effect.flatMap(Effect.service(Idempotency.IdempotencyKey), (key) => {
  const run = record({ id, key, done: false, interrupted: false })
  return Effect.as(Effect.sleep(millis), "slept").pipe(Effect.tap(() => Effect.sync(() => { run.done = true })), Effect.onInterrupt(() => Effect.sync(() => { run.interrupted = true })))
}))
const note = Fn.implement(Note)(({ n }) => Effect.map(Effect.service(Idempotency.IdempotencyKey), (key) => (record({ n, key, at: Date.now() }), n)))
// (1 to n, one each millis, recording how many it has sent)
const drip = Fn.implement(Drip)(({ id, n, millis }) => Ch.fromTransform(() => Effect.sync(() => {
  const run = record({ id, sent: 0 })
  return Effect.suspend(() => run.sent >= n ? Cause.done("done") : Effect.as(Effect.sleep(millis), run.sent + 1).pipe(Effect.tap((i) => Effect.sync(() => { run.sent = i }))))
})))
const Echo = Actor.define("echo23cf", { methods: { echo: { argument: Schema.String, result: Schema.String } } })
const echo = Actor.implement(Echo)({ methods: { echo: ({ argument, succeed }) => [succeed(argument)] } })
const hosted = host({ actors: [echo], functions: Layer.mergeAll(total, keyed, ticks, fails, slow, note, drip) })
// (each function object a /fn/ call reached, by the id its argument names, so this test can evict it)
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(state, env); this.cut = state }
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/evict") { this.cut.abort("evicted"); return new Response("evicted") }
    if (url.pathname === "/fncall") { const id = (await request.clone().json()).wire.argument?.id; if (id !== undefined) (globalThis.__objects23 ??= new Map()).set(id, this.cut.id.toString()) }
    return super.fetch(request)
  }
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === "/runs") return new Response(JSON.stringify(globalThis.__runs23 ?? []))
    if (url.pathname.startsWith("/evictfn/")) { try { await env.SHEM.get(env.SHEM.idFromString(globalThis.__objects23.get(url.pathname.slice("/evictfn/".length)))).fetch("https://shem/evict", { method: "POST", body: "{}" }) } catch {} return new Response("evicted") }
    // /drive/<rest>: the real Worker, given a request whose signal this test aborts 300 ms in, as the platform does
    // when a client goes away (Miniflare's local server does not notice a disconnect; see ticket4-abort)
    if (url.pathname.startsWith("/drive/")) {
      const ac = new AbortController()
      const inner = new Request("http://shem/" + url.pathname.slice("/drive/".length), { method: "POST", body: await request.text(), signal: ac.signal })
      setTimeout(() => ac.abort(), 300)
      try { const r = await hosted.worker.fetch(inner, env); await r.text(); return new Response("answered") } catch { return new Response("aborted") }
    }
    return hosted.worker.fetch(request, env)
  }
}
`
const { Total, Keyed, Ticks, Fails, Note } = new Function("Fn", "Schema", `${definitions}; return { Total, Keyed, Ticks, Fails, Slow, Note }`)(Fn, Schema)
const dir = tempDir(join(tmpdir(), "shem-cf-t23-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const make = (persist) => new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }, ...(persist ? { durableObjectsPersist: persist } : {})
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const post = async (mf, path, body, headers = {}, ms = 10000) => {
  const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", headers, signal: AbortSignal.timeout(ms), ...(body === undefined ? {} : { body }) })
  return { status: r.status, text: await r.text() }
}
const runs = async (mf) => JSON.parse((await post(mf, "/runs")).text)
/** A client process over the Worker: `gone()` makes its fetch refuse, as a process that has ended does. */
const caller = (mf) => {
  let alive = true
  const layer = ShemProvider.remote({ functions: [Total, Keyed, Ticks, Fails, Note] }).pipe(Layer.provideMerge(Http.provider("http://shem", {
    fetch: async (url, init) => { if (!alive) throw new Error("this process has ended"); return mf.dispatchFetch(url, init) }
  })))
  return { layer, gone: () => { alive = false } }
}
const saved = console.error
try {
  console.error = () => {}
  const mf = make()
  try {
    await check("T23-CF1 the Worker serves /fn/<name> as Http.handler does: a call, its key, an error, a stream, a function that receives (NDJSON in), 404 and 400", async () => {
      assert.deepEqual(await post(mf, "/fn/keyed23cf", JSON.stringify({ tag: "a" }), { "idempotency-key": "k1" }), { status: 200, text: '"a:k1"' })
      assert.deepEqual(await post(mf, "/fn/fails23cf", '"x"'), { status: 422, text: '{"error":"no x"}' })
      assert.equal((await post(mf, "/fn/ticks23cf", JSON.stringify({ to: 2 }))).text, '{"element":1}\n{"element":2}\n{"result":"done"}\n')
      assert.equal((await post(mf, "/fn/total23cf", '{"argument":{"start":10}}\n{"element":1}\n{"element":2}\n{"element":0}\n')).text, '{"element":11}\n{"element":13}\n{"result":13}\n')
      assert.equal((await post(mf, "/fn/total23cf", '{"argument":{"start":10}}\n{"element":"x"}\n')).text, '{"defect":"element 1 sent does not match the method\'s Schema"}\n')
      assert.equal((await post(mf, "/fn/nosuch", "{}")).status, 404)
      assert.equal((await post(mf, "/fn/keyed23cf", JSON.stringify({ tag: 1 }))).status, 400)
      assert.equal((await post(mf, "/fn/keyed23cf", "{")).status, 400)
      // (the actors' routes as before)
      assert.deepEqual(await post(mf, "/echo23cf/arg%3A/echo", '"hi"'), { status: 200, text: '"hi"' })
    })
    await check("T23-CF2 through Http.provider: a function's call, its key, its error, its stream, and one that receives", () => Effect.runPromise(Effect.gen(function* () {
      assert.equal(yield* Idempotency.withIdempotencyKey(Fn.client(Keyed)({ tag: "b" }), "k2"), "b:k2")
      assert.equal(yield* Effect.flip(Fn.client(Fails)("y")), "no y")
      assert.deepEqual(Array.from(yield* Ch.runCollect(Fn.client(Ticks)({ to: 3 }))), [1, 2, 3])
      const running = []
      const t = yield* Ch.runForEach(Ch.pipeTo(Ch.fromIterable([1, 2, 0]), Fn.client(Total)({ start: 5 })), (x) => Effect.sync(() => { running.push(x) }))
      assert.deepEqual([running, t], [[6, 8], 8])
    }).pipe(Effect.provide(caller(mf).layer))))
    await check("T23-CF3 a function that receives streams both ways at once through the Worker (each element sent once the one before has come back)", () => Effect.runPromise(Effect.gen(function* () {
      const back = []
      const gates = [yield* Deferred.make(), yield* Deferred.make()]
      const source = Ch.fromEffect(Effect.succeed(1)).pipe(Ch.concatWith(() => Ch.fromEffect(Effect.as(Deferred.await(gates[0]), 2))),
        Ch.concatWith(() => Ch.fromEffect(Effect.as(Deferred.await(gates[1]), 0))))
      const sum = yield* Effect.timeout(Ch.runForEach(Ch.pipeTo(source, Fn.client(Total)({ start: 100 })), (x) => Effect.suspend(() => { back.push(x); return Deferred.succeed(gates[back.length - 1], undefined) })), "10 seconds")
      assert.deepEqual({ back, sum }, { back: [101, 103], sum: 103 })
    }).pipe(Effect.provide(caller(mf).layer))))
    await check("T23-CF4 a caller going away interrupts the function's call in its object; the control, not cut off, finishes", async () => {
      assert.deepEqual(await post(mf, "/fn/slow23cf", JSON.stringify({ id: "control", millis: 200 })), { status: 200, text: '"slept"' })
      const how = (await post(mf, "/drive/fn/slow23cf", JSON.stringify({ id: "cut", millis: 1500 }))).text
      assert.ok(how === "answered" || how === "aborted", how)
      await sleep(2000)
      const seen = (await runs(mf)).filter((r) => r.id !== undefined).map(({ key: _key, ...r }) => r)
      assert.deepEqual(seen, [{ id: "control", done: true, interrupted: false }, { id: "cut", done: false, interrupted: true }])
    })
    await check("T23-CF5 a call is kept in its function object as an actor's is: evicted mid-call, it runs again with its key, and its caller hears its real end, as a receipt's would", async () => {
      const answer = post(mf, "/fn/slow23cf", JSON.stringify({ id: "evicted", millis: 800 }), { "idempotency-key": "t23-kept" })
      await sleep(300)
      assert.equal((await post(mf, "/evictfn/evicted")).text, "evicted")
      assert.deepEqual(await answer, { status: 200, text: '"slept"' }, "its caller did not hear the end of the call run again")
      const again = (await runs(mf)).filter((r) => r.id === "evicted")
      assert.deepEqual(again.map(({ key, done }) => ({ key, done })), [{ key: "t23-kept", done: false }, { key: "t23-kept", done: true }], `not run again with its key: ${JSON.stringify(again)}`)
      // (and once: not again from the watchdog alarm, ten seconds on)
      await sleep(11000)
      assert.equal((await runs(mf)).filter((r) => r.id === "evicted").length, 2, "a finished call ran again")
    })
    await check("T23-CF6 a stream evicted after an element: its caller hears that run's elements, each once, then interruption (the run it heard was lost; another need not be the same), and the call, run again, is interrupted with it, so the later run goes on unheard no further", async () => {
      const answer = post(mf, "/fn/drip23cf", JSON.stringify({ id: "drip", n: 4, millis: 250 }))
      await sleep(650)
      assert.equal((await post(mf, "/evictfn/drip")).text, "evicted")
      const got = await answer
      assert.equal(got.status, 200)
      const lines = got.text.trim().split("\n")
      assert.equal(lines.at(-1), '{"interrupted":true}', got.text)
      assert.deepEqual(lines.slice(0, -1), lines.slice(0, -1).map((_, i) => `{"element":${i + 1}}`), `not one run's elements, each once: ${got.text}`)
      assert.ok(lines.length >= 2 && lines.length <= 4, got.text)
      await sleep(1500)
      const seen = (await runs(mf)).filter((r) => r.id === "drip")
      assert.equal(seen.length, 2, `not cut off mid-stream and run again: ${JSON.stringify(seen)}`)
      assert.ok(seen[0].sent >= 1 && seen[0].sent < 4 && seen[1].sent < 4, `the later run went on to its end: ${JSON.stringify(seen)}`)
      // (stopped: no further element and no further run, a second on)
      await sleep(1000)
      assert.deepEqual((await runs(mf)).filter((r) => r.id === "drip"), seen, "the later run went on after its caller heard interruption")
    })
    await check("T23-CF7 a stream evicted before its first element: its caller hears the run again in full, each element once, then its end", async () => {
      // (its answer awaited past the watchdog: a run lost before its first element may be run again by the function
      // object's watchdog alarm, 10 s on (WATCHDOG), rather than at its caller's asking; a 10 s wait, the watchdog's
      // own, timed out on a loaded machine)
      const answer = post(mf, "/fn/drip23cf", JSON.stringify({ id: "early", n: 3, millis: 1000 }), {}, 60_000)
      // (evicted once its run has begun and before its first element: seen in what the run records, not at a fixed
      // time, which on a loaded machine fell before the call had reached its object, and nothing was evicted)
      for (const end = Date.now() + 30_000; !(await runs(mf)).some((r) => r.id === "early");) { if (Date.now() > end) throw new Error("the run never began"); await sleep(20) }
      assert.equal((await post(mf, "/evictfn/early")).text, "evicted")
      const first = (await runs(mf)).find((r) => r.id === "early")
      assert.equal(first.sent, 0, `the control: evicted after its first element (sent ${first.sent}), not before`)
      assert.deepEqual(await answer, { status: 200, text: '{"element":1}\n{"element":2}\n{"element":3}\n{"result":"done"}\n' })
      assert.equal((await runs(mf)).filter((r) => r.id === "early").length, 2, "not cut off and run again")
    })
    await check("T21-CF1 through Http.provider, a function's triggerAt is kept by the Worker: run once, with its key, at its time, its caller gone", async () => {
      const c = caller(mf)
      const due = Date.now() + 600
      await Effect.runPromise(Effect.provide(Idempotency.withIdempotencyKey(Fn.client(Note).triggerAt(new Date(due), { n: 1 }), "t21-cf-key"), c.layer))
      c.gone()
      const notes = async () => (await runs(mf)).filter((r) => r.n !== undefined)
      // (the control, judged only while it is not yet due: on a loaded machine the steps before can take past its time)
      const early = await notes()
      if (Date.now() < due) assert.deepEqual(early, [], "the control: it is not due yet")
      await sleep(1400)
      const seen = await notes()
      assert.deepEqual(seen.map(({ n, key }) => ({ n, key })), [{ n: 1, key: "t21-cf-key" }], `not run once with its key: ${JSON.stringify(seen)}`)
      assert.ok(seen[0].at >= due - 5, `it ran before its time: ${seen[0].at - due} ms`)
      await sleep(600)
      assert.equal((await notes()).length, 1, "it ran again")
    })
    await check("T21-CF2 POST /fn/<name> with Trigger-At answers 202 once kept; a time that is none, a function that streams, an argument that does not decode: 400", async () => {
      const before = (await runs(mf)).filter((r) => r.n !== undefined).length
      const at = new Date(Date.now() + 300).toISOString()
      assert.equal((await post(mf, "/fn/note23cf", '{"n":3}', { "trigger-at": at, prefer: "respond-async", "idempotency-key": "t21-cf-hand" })).status, 202)
      assert.equal((await post(mf, "/fn/note23cf", '{"n":4}', { "trigger-at": "soon" })).status, 400)
      assert.equal((await post(mf, "/fn/ticks23cf", '{"to":1}', { "trigger-at": at })).status, 400)
      assert.equal((await post(mf, "/fn/note23cf", '{"n":"x"}', { "trigger-at": at })).status, 400)
      // (respond-async alone: now)
      assert.equal((await post(mf, "/fn/note23cf", '{"n":5}', { prefer: "respond-async", "idempotency-key": "t21-cf-now" })).status, 202)
      await sleep(1200)
      const seen = (await runs(mf)).filter((r) => r.n !== undefined).slice(before).map(({ n, key }) => ({ n, key })).sort((a, b) => a.n - b.n)
      assert.deepEqual(seen, [{ n: 3, key: "t21-cf-hand" }, { n: 5, key: "t21-cf-now" }])
    })
  } finally { await mf.dispose() }
  await check("T21-CF3 a function's triggerAt sent through Http.provider and due after a restart of the runtime runs once, with its key", async () => {
    const persist = join(dir, "state")
    const first = make(persist)
    try {
      const c = caller(first)
      await Effect.runPromise(Effect.provide(Idempotency.withIdempotencyKey(Fn.client(Note).triggerAt(new Date(Date.now() + 1500), { n: 7 }), "t21-cf-restart"), c.layer))
      assert.deepEqual(await runs(first), [], "the control: it is not due before the restart")
    } finally { await first.dispose() }
    const second = make(persist)
    try {
      // (nothing touches the function object: its alarm wakes it)
      let seen = []
      const t0 = Date.now()
      while (Date.now() - t0 < 6000 && seen.length === 0) { await sleep(200); seen = await runs(second) }
      assert.deepEqual(seen.map(({ n, key }) => ({ n, key })), [{ n: 7, key: "t21-cf-restart" }], "a triggerAt due after a restart was lost")
      await sleep(800)
      assert.equal((await runs(second)).length, 1, "it ran again")
    } finally { await second.dispose() }
  })
} finally { console.error = saved; rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
