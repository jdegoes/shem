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
import { WATCHDOG } from "./watchdog.js"
${definitions}
// (what each run did, in the isolate every object shares on Miniflare)
const record = (r) => { (globalThis.__runs23 ??= []).push(r); return r }
// (the first run of an id the test evicts waits where the test cuts it, until it is evicted: "evicted" (T23-CF5) before
// its end, "drip" (T23-CF6) after its first element, "early" (T23-CF7) before its first. Cut at fixed times instead,
// on a loaded machine (8 copies beside 24 busy loops and 8 disk hogs, 2026-12-15) the eviction came before the call
// had reached its object, or after its end, and nothing was cut: the call ran to its end once)
const holds = { evicted: Infinity, drip: 1, early: 0 }
const firstRun = (id) => (globalThis.__runs23 ?? []).every((r) => r.id !== id)
// (a running total of what it is sent, from start, each emitted; 0 ends it with the total)
const total = Fn.implement(Total)(({ start }) => Ch.fromTransform((input) => Effect.sync(() => {
  let sum = start
  return Effect.flatMap(Effect.orDie(input), (n) => n === 0 ? Cause.done(sum) : Effect.sync(() => { sum += n; return sum }))
})))
const keyed = Fn.implement(Keyed)(({ tag }) => Effect.map(Effect.service(Idempotency.IdempotencyKey), (k) => tag + ":" + k))
const ticks = Fn.implement(Ticks)(({ to }) => Ch.fromIterable((function* () { for (let i = 1; i <= to; i++) yield i; return "done" })()))
const fails = Fn.implement(Fails)((s) => Effect.fail("no " + s))
const slow = Fn.implement(Slow)(({ id, millis }) => Effect.flatMap(Effect.service(Idempotency.IdempotencyKey), (key) => {
  const held = firstRun(id) && holds[id] === Infinity
  const run = record({ id, key, done: false, interrupted: false })
  return Effect.as(held ? Effect.never : Effect.sleep(millis), "slept").pipe(Effect.tap(() => Effect.sync(() => { run.done = true })), Effect.onInterrupt(() => Effect.sync(() => { run.interrupted = true })))
}))
const note = Fn.implement(Note)(({ n }) => Effect.map(Effect.service(Idempotency.IdempotencyKey), (key) => (record({ n, key, at: Date.now() }), n)))
// (1 to n, one each millis, recording how many it has sent)
const drip = Fn.implement(Drip)(({ id, n, millis }) => Ch.fromTransform(() => Effect.sync(() => {
  const held = firstRun(id) ? holds[id] : undefined
  const run = record({ id, sent: 0 })
  return Effect.suspend(() => run.sent >= n ? Cause.done("done") : run.sent === held ? Effect.never : Effect.as(Effect.sleep(millis), run.sent + 1).pipe(Effect.tap((i) => Effect.sync(() => { run.sent = i }))))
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
    // (the function object's watchdog, as the provider has it: a call run again by it is waited for that long)
    if (url.pathname === "/watchdog") return new Response(String(WATCHDOG))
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
  // (`ms`: a time, or an AbortSignal a check aborts once it knows how long to wait)
  const signal = typeof ms === "number" ? AbortSignal.timeout(ms) : ms
  const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", headers, signal, ...(body === undefined ? {} : { body }) })
  return { status: r.status, text: await r.text() }
}
const runs = async (mf) => JSON.parse((await post(mf, "/runs")).text)
/** Until a run of `id` is recorded (`ok` of it, if given); answers how long that took from `since`: what this machine
 *  takes now to get a call to its object and begun, the scheduling a later wait is measured by. */
const begun = async (mf, id, since, ok = () => true) => {
  for (const end = Date.now() + 30_000; !(await runs(mf)).some((r) => r.id === id && ok(r));) { if (Date.now() > end) throw new Error(`the run of ${id} never began`); await sleep(20) }
  return Date.now() - since
}
/** How long to wait for a call that the function object's watchdog may run again: the watchdog (read from the
 *  provider, `/watchdog`), then the run's own time, each step given four times what beginning the first run took
 *  (`lag`, measured; at least 250 ms): the alarm, the run again, and the end delivered. */
const pastWatchdog = async (mf, lag, runMs) => Number((await post(mf, "/watchdog")).text) + runMs + 4 * Math.max(lag, 250)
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
      // (its answer awaited past the watchdog, `pastWatchdog`: run again by the function object's watchdog alarm or at
      // its caller's asking; a fixed 10 s timed out under load, 2 of 8 copies beside 24 busy loops and 8 disk hogs)
      const ac = new AbortController(), sent = Date.now()
      const answer = post(mf, "/fn/slow23cf", JSON.stringify({ id: "evicted", millis: 800 }), { "idempotency-key": "t23-kept" }, ac.signal)
      // (evicted once its run has begun, seen in what it records: the run waits until then, `holds`)
      const lag = await begun(mf, "evicted", sent)
      assert.equal((await post(mf, "/evictfn/evicted")).text, "evicted")
      const wait = await pastWatchdog(mf, lag, 800)
      const timer = setTimeout(() => ac.abort(new Error(`no answer ${wait} ms after the eviction (the watchdog, the run, and 4 times the ${lag} ms its first run took to begin)`)), wait)
      try { assert.deepEqual(await answer, { status: 200, text: '"slept"' }, "its caller did not hear the end of the call run again") } finally { clearTimeout(timer) }
      const again = (await runs(mf)).filter((r) => r.id === "evicted")
      assert.deepEqual(again.map(({ key, done }) => ({ key, done })), [{ key: "t23-kept", done: false }, { key: "t23-kept", done: true }], `not run again with its key: ${JSON.stringify(again)}`)
      // (and once: not again from the watchdog alarm, a watchdog on)
      await sleep(await pastWatchdog(mf, lag, 0))
      assert.equal((await runs(mf)).filter((r) => r.id === "evicted").length, 2, "a finished call ran again")
    })
    await check("T23-CF6 a stream evicted after an element: its caller hears that run's elements, each once, then interruption (the run it heard was lost; another need not be the same), and the call, run again, is interrupted with it, so the later run goes on unheard no further", async () => {
      // (evicted once its caller has heard its first element, read as it comes: the run waits after it, `holds`)
      const r = await mf.dispatchFetch("http://shem/fn/drip23cf", { method: "POST", body: JSON.stringify({ id: "drip", n: 4, millis: 250 }), signal: AbortSignal.timeout(60_000) })
      assert.equal(r.status, 200)
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
      let text = ""
      while (!text.includes("\n")) { const { done, value } = await reader.read(); if (done) break; text += value }
      assert.equal((await post(mf, "/evictfn/drip")).text, "evicted")
      for (;;) { const { done, value } = await reader.read(); if (done) break; text += value }
      const got = { text }
      const lines = got.text.trim().split("\n")
      assert.equal(lines.at(-1), '{"interrupted":true}', got.text)
      assert.deepEqual(lines.slice(0, -1), lines.slice(0, -1).map((_, i) => `{"element":${i + 1}}`), `not one run's elements, each once: ${got.text}`)
      assert.ok(lines.length >= 2 && lines.length <= 4, got.text)
      // (run again: seen in what the runs record, not after a fixed 1.5 s, which a loaded machine can take to begin it)
      let seen = []
      for (const end = Date.now() + 30_000; (seen = (await runs(mf)).filter((r) => r.id === "drip")).length < 2 && Date.now() < end;) await sleep(50)
      assert.equal(seen.length, 2, `not cut off mid-stream and run again: ${JSON.stringify(seen)}`)
      // (and stopped by the interruption its caller heard: no element more over a second)
      await sleep(1000)
      seen = (await runs(mf)).filter((r) => r.id === "drip")
      assert.ok(seen[0].sent >= 1 && seen[0].sent < 4 && seen[1].sent < 4, `the later run went on to its end: ${JSON.stringify(seen)}`)
      // (stopped: no further element and no further run, a second on)
      await sleep(1000)
      assert.deepEqual((await runs(mf)).filter((r) => r.id === "drip"), seen, "the later run went on after its caller heard interruption")
    })
    await check("T23-CF7 a stream evicted before its first element: its caller hears the run again in full, each element once, then its end", async () => {
      // (its answer awaited past the watchdog, `pastWatchdog`: a run lost before its first element may be run again by
      // the function object's watchdog alarm (WATCHDOG) rather than at its caller's asking; a wait of the watchdog's
      // own 10 s timed out on a loaded machine)
      const ac = new AbortController(), sent = Date.now()
      const answer = post(mf, "/fn/drip23cf", JSON.stringify({ id: "early", n: 3, millis: 1000 }), {}, ac.signal)
      // (evicted once its run has begun and before its first element: seen in what the run records, not at a fixed
      // time, which on a loaded machine fell before the call had reached its object, and nothing was evicted)
      const lag = await begun(mf, "early", sent)
      assert.equal((await post(mf, "/evictfn/early")).text, "evicted")
      const wait = await pastWatchdog(mf, lag, 3000)
      const timer = setTimeout(() => ac.abort(new Error(`no answer ${wait} ms after the eviction (the watchdog, the run, and 4 times the ${lag} ms its first run took to begin)`)), wait)
      const first = (await runs(mf)).find((r) => r.id === "early")
      assert.equal(first.sent, 0, `the control: evicted after its first element (sent ${first.sent}), not before`)
      try { assert.deepEqual(await answer, { status: 200, text: '{"element":1}\n{"element":2}\n{"element":3}\n{"result":"done"}\n' }) } finally { clearTimeout(timer) }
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
    // (due once the runtime is restarted: its time set ahead by what sending it, looking and stopping the runtime took,
    // as measured. Under load, 8 copies beside 24 busy loops and 8 disk hogs, those took past a fixed 1.5 s, and it ran,
    // rightly, before the restart, in all 8 (2026-12-15). A run seen before its time fails the check; a runtime
    // stopped only after its time had passed is the case missed, made again with its time that much further ahead)
    let persist, due, ahead = 1500
    const tries = []
    for (;;) {
      persist = join(dir, `state-${tries.length}`)
      const first = make(persist)
      const began = Date.now()
      due = began + ahead
      try {
        const c = caller(first)
        await Effect.runPromise(Effect.provide(Idempotency.withIdempotencyKey(Fn.client(Note).triggerAt(new Date(due), { n: 7 }), "t21-cf-restart"), c.layer))
        const seen = await runs(first)
        assert.deepEqual(seen.filter((r) => r.at < due), [], `it ran before its time, ${due}`)
        if (Date.now() < due) assert.deepEqual(seen, [], "the control: it is not due before the restart")
      } finally { await first.dispose() }
      const stopped = Date.now()
      tries.push(`${ahead} ms ahead: stopped ${stopped - began} ms in`)
      if (stopped < due) break
      if (tries.length >= 3) throw new Error(`its time came before the runtime had stopped each time: ${tries.join("; ")}`)
      ahead = 3 * (stopped - began)
    }
    const second = make(persist)
    try {
      // (nothing touches the function object: its alarm wakes it)
      let seen = []
      const t0 = Date.now()
      while (Date.now() - Math.max(t0, due) < 6000 && seen.length === 0) { await sleep(200); seen = await runs(second) }
      assert.deepEqual(seen.map(({ n, key }) => ({ n, key })), [{ n: 7, key: "t21-cf-restart" }], "a triggerAt due after a restart was lost")
      await sleep(800)
      assert.equal((await runs(second)).length, 1, "it ran again")
    } finally { await second.dispose() }
  })
} finally { console.error = saved; rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
