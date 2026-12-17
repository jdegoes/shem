// Ticket 71, on Miniflare: a call triggered at a time through the Worker (`Trigger-At`, on an actor method's route,
// on the Worker's own `POST /call`, and on `/fn/<name>`) answers 202 with its timer's reference as the body and its id
// in `Shem-Timer`; the Worker serves `POST /<actor>/<key>/<method>/timers/<id>/cancel` and
// `POST /fn/<name>/timers/<id>/cancel`, sending the cancel to the object that keeps the timer (the actor's; a
// function's home, or the function object Effect code triggered it from). A pending timer cancelled answers
// `{"cancelled":true}` and never fires, past its time, after its object is evicted and after Miniflare restarts over
// the same storage (a timer left alone beside it fires, so the wait was long enough); cancelled again, fired, or never
// made, it answers `{"cancelled":false}` (a fired call's effect stands). Racing a cancel against the firing, exactly one
// holds. The listings carry the reference (`/?calls`) and the id (`inspect`'s timers). 400, 404 (NoSuchMethod for a
// method) as Http.handler answers them.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, Http, Invocation, ShemProvider } from "shem"
import { host } from "./shem-cloudflare.js"
const Counter = Actor.define("ctr71", { make: { start: Schema.Number }, methods: { next: { result: Schema.Number }, seen: { result: Schema.Number } } })
const counter = Actor.implement(Counter)({
  state: Schema.Number,
  on: { start: ({ argument: { start } }) => ({ state: start }) },
  methods: { next: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }), seen: ({ state, succeed }) => [succeed(state)] }
})
// (a function whose run is seen: it bumps the counter it names)
const Bump = Fn.define("bump71", { argument: Schema.Number, result: Schema.Number })
const bump = Fn.implement(Bump)((k) => Actor.client(Counter)({ start: k }).next()).pipe(Layer.provide(ShemProvider.remote({ actors: [Counter] })))
// (Effect code in a function object triggering a function at a time, and, asked, cancelling it there)
const Sched = Fn.define("sched71", { argument: { k: Schema.Number, ms: Schema.Number, cancel: Schema.Boolean }, result: Schema.String })
const sched = Fn.implement(Sched)(({ k, ms, cancel }) => Effect.gen(function* () {
  const ref = yield* Fn.client(Bump).triggerAt(new Date(Date.now() + ms), k)
  const c = cancel ? yield* Invocation.cancelTimer(ref) : undefined
  const again = cancel ? yield* Invocation.cancelTimer(ref) : undefined
  return JSON.stringify({ ref, c, again })
})).pipe(Layer.provide(ShemProvider.remote({ functions: [Bump] })))
const hosted = host({ actors: [counter], functions: Layer.mergeAll(bump, sched),
  inspection: (env) => Http.bearer({ token: "inspect-token" }) })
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
    if (url.pathname.startsWith("/evict/")) {
      try { await env.SHEM.get(env.SHEM.idFromName(decodeURIComponent(url.pathname.slice("/evict/".length)))).fetch("https://shem/evict", { method: "POST", body: "{}" }) } catch {}
      return new Response("evicted")
    }
    return hosted.worker.fetch(request, env)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-t71-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const persist = tempDir(join(dir, "objects-"))
const options = () => ({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }, durableObjectsPersist: persist,
  // (the Worker's event log, ticket 68, read by nothing here)
  handleRuntimeStdio: (stdout, stderr) => { stdout.resume(); stderr.resume() }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const saved = console.error
console.error = () => {}
let mf = new Miniflare(options())
const send = (path, init = {}) => mf.dispatchFetch(`http://shem${path}`, { method: "POST", ...init, signal: AbortSignal.timeout(30000) })
const json = (body) => ({ body: JSON.stringify(body), headers: { "content-type": "application/json" } })
const keyOf = (k) => `arg:${JSON.stringify({ start: k })}`
const pathOf = (k) => `/ctr71/${encodeURIComponent(keyOf(k))}`
const sleep = (ms) => new Promise((go) => setTimeout(go, ms))
const iso = (ms) => new Date(ms).toISOString()
/** Trigger counter k's next at `at` on its route: the 202's reference, checked against its headers. */
const triggerActor = async (k, at) => {
  const r = await send(`${pathOf(k)}/next`, { headers: { prefer: "respond-async", "trigger-at": iso(at) } })
  assert.equal(r.status, 202, await r.clone().text())
  const ref = await r.json()
  assert.equal(r.headers.get("shem-timer"), ref.timer)
  assert.equal(r.headers.get("trigger-at"), iso(at))
  assert.equal(r.headers.get("preference-applied"), "respond-async")
  return ref
}
const triggerFn = async (k, at) => {
  const r = await send("/fn/bump71", { ...json(k), headers: { "content-type": "application/json", prefer: "respond-async", "trigger-at": iso(at) } })
  assert.equal(r.status, 202, await r.clone().text())
  const ref = await r.json()
  assert.equal(r.headers.get("shem-timer"), ref.timer)
  assert.equal(r.headers.get("trigger-at"), iso(at))
  return ref
}
const cancelPath = (ref) => "function" in ref ? `/fn/${encodeURIComponent(ref.function)}/timers/${encodeURIComponent(ref.timer)}/cancel`
  : `/${encodeURIComponent(ref.actor.actor)}/${encodeURIComponent(ref.actor.key)}/${encodeURIComponent(ref.method)}/timers/${encodeURIComponent(ref.timer)}/cancel`
const cancel = async (ref) => {
  const r = await send(cancelPath(ref))
  assert.equal(r.status, 200, await r.clone().text())
  return r.json()
}
/** Counter k's state (seen, which changes nothing). */
const seen = async (k) => {
  const r = await send(`${pathOf(k)}/seen`)
  assert.equal(r.status, 200, await r.clone().text())
  return r.json()
}
const evict = async (name) => { await send(`/evict/${encodeURIComponent(name)}`) }
const restart = async () => { await mf.dispose(); mf = new Miniflare(options()) }
const T = /^t-[0-9a-f-]{36}$/
try {
  await check("T71-CF1 an actor method triggered at a time answers 202 with its reference and Shem-Timer (its route and POST /call); listed with its reference and inspected with its id; cancelled: true, again false; never fires past its time, after its object is evicted and Miniflare restarted; the timer beside it fires once; Prefer: respond-async alone is still null with no Shem-Timer", async () => {
    const at = Date.now() + 2500
    const a = await triggerActor(1, at)
    assert.deepEqual(a, { actor: { actor: "ctr71", key: keyOf(1) }, method: "next", timer: a.timer })
    assert.match(a.timer, T)
    const r = await send("/call", { ...json({ actor: "ctr71", key: keyOf(1), method: "next" }), headers: { "content-type": "application/json", "trigger-at": iso(at) } })
    assert.equal(r.status, 202, await r.clone().text())
    const b = await r.json()
    assert.deepEqual(b, { actor: { actor: "ctr71", key: keyOf(1) }, method: "next", timer: r.headers.get("shem-timer") })
    assert.notEqual(a.timer, b.timer)
    const kept = await triggerActor(1, at)
    const now = await send(`${pathOf(1)}/next`, { headers: { prefer: "respond-async" } })
    assert.deepEqual([now.status, await now.text(), now.headers.get("shem-timer")], [202, "null", null])
    const listed = await (await mf.dispatchFetch(`http://shem/?calls&actor=ctr71&key=${encodeURIComponent(keyOf(1))}`, { headers: { authorization: "Bearer inspect-token" } })).json()
    assert.deepEqual(listed.calls.filter((c) => c.kind === "timed").map((c) => c.timer).sort((x, y) => x.timer < y.timer ? -1 : 1), [a, b, kept].sort((x, y) => x.timer < y.timer ? -1 : 1))
    const inspected = await (await mf.dispatchFetch(`http://shem${pathOf(1)}`, { headers: { authorization: "Bearer inspect-token" } })).json()
    assert.deepEqual(inspected.timers.map((t) => t.timer).sort(), [a.timer, b.timer, kept.timer].sort())
    assert.deepEqual(await cancel(a), { cancelled: true })
    assert.deepEqual(await cancel(b), { cancelled: true })
    assert.deepEqual(await cancel(a), { cancelled: false }, "cancelled before")
    await evict(`ctr71/${keyOf(1)}`)
    await restart()
    await sleep(Math.max(0, at - Date.now()) + 2000)
    assert.equal(await seen(1), 3, "start 1, the call sent now and the timer left alone, not the cancelled two")
    assert.deepEqual(await cancel(kept), { cancelled: false }, "fired")
    assert.deepEqual(await cancel(a), { cancelled: false })
  })
  await check("T71-CF2 a timer that fired answers cancelled false and its effect stands; an id never made, or another method's, answers false; 404 no actor, 404 NoSuchMethod, 400 a key that does not decode or a path not URI-encoded", async () => {
    const ref = await triggerActor(2, Date.now() + 200)
    for (let i = 0; i < 100 && (await seen(2)) !== 3; i++) await sleep(100)
    assert.equal(await seen(2), 3)
    assert.deepEqual(await cancel(ref), { cancelled: false })
    assert.equal(await seen(2), 3, "the effect stands")
    assert.deepEqual(await cancel({ ...ref, timer: "t-00000000-0000-4000-8000-000000000000" }), { cancelled: false })
    const pending = await triggerActor(2, Date.now() + 3_600_000)
    assert.deepEqual(await cancel({ ...pending, method: "seen" }), { cancelled: false }, "another method's")
    assert.deepEqual(await cancel(pending), { cancelled: true })
    const r404 = await send(`/ctr7/${encodeURIComponent(keyOf(2))}/next/timers/t-x/cancel`)
    assert.equal(r404.status, 404)
    const m404 = await send(`${pathOf(2)}/nxt/timers/t-x/cancel`)
    assert.equal(m404.status, 404)
    assert.equal((await m404.json()).unavailable.reason._tag, "NoSuchMethod")
    assert.equal((await send(`/ctr71/${encodeURIComponent('arg:{"start":"x"}')}/next/timers/t-x/cancel`)).status, 400)
    assert.equal((await send(`${pathOf(2)}/next/timers/%E0%A4%A/cancel`)).status, 400)
    assert.equal((await send("/fn/nope71/timers/t-x/cancel")).status, 404)
  })
  await check("T71-CF3 a function triggered at a time through /fn/<name> answers its reference and Shem-Timer; cancelled true, again false; never runs past its time, after a restart; the one left alone runs; fired answers false; an id never made false", async () => {
    const at = Date.now() + 2500
    const a = await triggerFn(30, at)
    assert.deepEqual(a, { function: "bump71", timer: a.timer })
    assert.match(a.timer, T)
    const kept = await triggerFn(30, at)
    assert.deepEqual(await cancel(a), { cancelled: true })
    assert.deepEqual(await cancel(a), { cancelled: false })
    await restart()
    await sleep(Math.max(0, at - Date.now()) + 2000)
    for (let i = 0; i < 50 && (await seen(30)) !== 31; i++) await sleep(100)
    assert.equal(await seen(30), 31, "the one left alone ran, the cancelled one did not")
    assert.deepEqual(await cancel(kept), { cancelled: false }, "fired")
    assert.deepEqual(await cancel({ function: "bump71", timer: "t-00000000-0000-4000-8000-000000000000" }), { cancelled: false })
  })
  await check("T71-CF4 a function triggered at a time by Effect code in a function object answers its reference; cancelled there by Invocation.cancelTimer (true, then false), or through the Worker's route (true, again false), it never runs, after a restart too; the one left alone runs", async () => {
    const run = async (body) => {
      const r = await send("/fn/sched71", json(body))
      assert.equal(r.status, 200, await r.clone().text())
      return JSON.parse(await r.json())
    }
    const here = await run({ k: 40, ms: 1500, cancel: true })
    assert.deepEqual([here.ref.function, here.c, here.again], ["bump71", { cancelled: true }, { cancelled: false }])
    assert.match(here.ref.timer, T)
    const there = await run({ k: 41, ms: 2500, cancel: false })
    const kept = await run({ k: 42, ms: 2500, cancel: false })
    assert.deepEqual(await cancel(there.ref), { cancelled: true })
    assert.deepEqual(await cancel(there.ref), { cancelled: false })
    assert.deepEqual(await cancel(here.ref), { cancelled: false })
    await restart()
    await sleep(4000)
    for (let i = 0; i < 50 && (await seen(42)) !== 43; i++) await sleep(100)
    assert.deepEqual([await seen(40), await seen(41), await seen(42)], [40, 41, 43])
    assert.deepEqual(await cancel(kept.ref), { cancelled: false }, "fired")
  })
  await check("T71-CF5 racing a cancel against the firing (actor and function timers, cancels sent around the due time): exactly one holds, cancelled true and no run, or false and the call ran", async () => {
    const cases = Array.from({ length: 16 }, (_, i) => ({ k: 500 + i, fn: i % 2 === 1, skew: (i % 8) * 15 - 50 }))
    const base = Date.now() + 1500
    const refs = await Promise.all(cases.map((c) => c.fn ? triggerFn(c.k, base) : triggerActor(c.k, base)))
    const answers = await Promise.all(cases.map(async (c, i) => { await sleep(Math.max(0, base + c.skew - Date.now())); return cancel(refs[i]) }))
    await sleep(2500)
    for (const [i, c] of cases.entries()) {
      let n = await seen(c.k)
      for (let j = 0; j < 30 && !answers[i].cancelled && n === c.k; j++) { await sleep(100); n = await seen(c.k) }
      assert.equal(n, answers[i].cancelled ? c.k : c.k + 1, `case ${i} (${c.fn ? "function" : "actor"}, ${c.skew} ms): ${JSON.stringify(answers[i])}, counter ${n}`)
    }
  })
} finally {
  console.error = saved
  await mf.dispose()
}
if (failed) process.exit(1)
