// The first-call bound on Miniflare (`START_BOUND`): a caller whose actor's object never answers hears `Unavailable`
// (`Unconfirmed`, `ran: true`: the object may have opened the call) at the bound, by every way a call reaches an object;
// and the start lag of an object evicted and reached again is measured against the bound. (A caller whose object was
// lost and cannot be reached again hears the same after its reconnects: reconnect-bounds.mjs RB-CF3.)
//
// - FCB-CF1: an object whose `/call` awaits without end (a 10-minute timer: an event pending, so workerd does not take
//   the request for hung): a call over Shem's HTTP route and one over the Worker's `POST /call` each end Unavailable,
//   Unconfirmed, ran, at the bound; the control: the same request sent to the object with no bound (`/raw`) has no answer
//   at the bound and 15 s past it, so nothing but Shem's bound ends it.
// - FCB-CF3: the start lag: an object evicted, then called, 8 times; each call answers, and the longest is reported
//   against the bound.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Effect, Exit, Schema } from "effect"
import { Actor, Fn, Call, Method } from "shem"
import { host, START_BOUND } from "./shem-cloudflare.js"
const Long = Fn.define("longsb", { argument: { millis: Schema.Number }, result: Schema.String })
const long = Fn.implement(Long)(({ millis }) => Effect.as(Effect.sleep(millis), "worked"))
const Job = Actor.define("jobsb", { make: { n: Schema.String }, methods: {
  run: { argument: { millis: Schema.Number }, result: Schema.String },
  steps: { argument: { millis: Schema.Number }, emits: Schema.Number, result: Schema.String } } })
const job = Actor.implement(Job)({
  methods: {
    run: Method.implement(Job.methods.run)({ calls: { f: Call.one(Long) }, on: {
      start: ({ argument, request }) => [request.f(argument)],
      response: { f: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] } } }),
    steps: Method.implement(Job.methods.steps)({ calls: { f: Call.one(Long) }, on: {
      start: ({ argument, request, emit }) => [emit(1), request.f(argument)],
      response: { f: ({ response, emit, succeed }) => [emit(2), succeed(Exit.isSuccess(response) ? response.value : "failed")] } } })
  }
})
const hosted = host({ actors: [job], functions: long })
// the objects whose /call awaits without end (by name)
const flags = (globalThis.__flagsSb ??= { stalled: new Set() })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(state, env); this.cut = state }
  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === "/evict") { this.cut.abort("evicted"); return new Response("evicted") }
    if (path === "/call") {
      const { name } = await request.clone().json()
      if (flags.stalled.has(name)) await new Promise((r) => setTimeout(r, 10 * 60_000))
    }
    return super.fetch(request)
  }
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const [, route, arg] = url.pathname.split("/").map(decodeURIComponent)
    if (route === "bound") return new Response(String(START_BOUND))
    if (route === "stall") { flags.stalled.add(arg); return new Response("stalled") }
    if (route === "evict") {
      try { await env.SHEM.get(env.SHEM.idFromName(arg)).fetch("https://shem/evict", { method: "POST", body: "{}" }) } catch {}
      return new Response("evicted")
    }
    // (the object's own /call, with no bound: workerd's answer alone)
    if (route === "raw") return env.SHEM.get(env.SHEM.idFromName(arg)).fetch("https://shem/call", { method: "POST", body: JSON.stringify({ name: arg, method: "run", argument: { millis: 1 }, handle: "xc-raw" }) })
    return hosted.worker.fetch(request, env)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-sb-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const check = async (name, f) => {
  try { const said = await f(); console.log(`ok - ${name}${said ? ` (${said})` : ""}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
/** A POST's status and body, and when it answered (ms from its start); "no answer" past `ms`. */
const post = async (path, body = "", ms = 10000) => {
  const began = Date.now()
  try { const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) }); return { status: r.status, text: await r.text(), took: Date.now() - began } }
  catch { return { status: 0, text: `no answer in ${ms / 1000} s`, took: Date.now() - began } }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const object = (n) => `jobsb/arg:{"n":"${n}"}`
const route = (n, method) => `/jobsb/${encodeURIComponent(`arg:{"n":"${n}"}`)}/${method}`
const saved = console.error
try {
  console.error = () => {}
  const bound = Number((await post("/bound")).text)
  assert.ok(bound > 0, "the bound")
  /** An answer that is Unavailable, Unconfirmed, ran, at the bound (from `from`, ms after the request began). */
  const notStarted = (what, a, from = 0) => {
    assert.equal(a.status, 500, `${what}: ${a.status} ${a.text}`)
    const u = JSON.parse(a.text).unavailable
    assert.equal(u?.reason?._tag, "Unconfirmed", `${what}: ${a.text}`)
    assert.equal(u.ran, true, `${what}: ${a.text}`)
    assert.ok(a.took - from >= bound - 1000, `${what}: answered ${a.took - from} ms on, before the bound of ${bound} ms`)
    assert.ok(a.took - from <= bound + 15_000, `${what}: answered ${a.took - from} ms on, long past the bound of ${bound} ms`)
    return u
  }
  await check("FCB-CF1 an object that never answers: a call over Shem's HTTP route and over the Worker's POST /call ends Unavailable at the first-call bound, Unconfirmed, ran; with no bound, workerd ends nothing", async () => {
    for (const n of ["s1", "s2", "s3"]) await post(`/stall/${encodeURIComponent(object(n))}`)
    const [overHttp, overCall, raw] = await Promise.all([
      post(route("s1", "run"), '{"millis":1}', bound + 30_000),
      post("/call", JSON.stringify({ actor: "jobsb", key: 'arg:{"n":"s2"}', method: "run", argument: { millis: 1 } }), bound + 30_000),
      post(`/raw/${encodeURIComponent(object("s3"))}`, "", bound + 15_000)
    ])
    const u = notStarted("over HTTP", overHttp)
    notStarted("over POST /call", overCall)
    assert.equal(raw.status, 0, `the control: the object's own /call, unbounded, answered ${raw.status} ${raw.text} after ${raw.took} ms`)
    console.log(`# ${u.reason.detail}`)
    return `${overHttp.took} and ${overCall.took} ms, the bound ${bound} ms; unbounded, no answer in ${Math.round(raw.took / 1000)} s`
  })
  await check("FCB-CF3 the start lag: an object evicted, then called, answers within the first-call bound; the longest measured against it", async () => {
    const took = []
    for (let i = 0; i < 8; i++) {
      assert.equal((await post(route("lag", "run"), '{"millis":1}')).status, 200, "the control: it answers")
      await post(`/evict/${encodeURIComponent(object("lag"))}`)
      const a = await post(route("lag", "run"), '{"millis":1}', bound + 15_000)
      assert.equal(a.status, 200, `${a.status} ${a.text}`)
      took.push(a.took)
    }
    const longest = Math.max(...took)
    assert.ok(longest < bound, `a call took ${longest} ms, past the bound of ${bound} ms`)
    return `8 calls after an eviction, the longest ${longest} ms, ${((longest / bound) * 100).toFixed(2)}% of the bound of ${bound} ms`
  })
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
