// Ticket 9, on Miniflare: a function call runs in an object of its own, not in its caller's, so a long call completes
// after its caller's object is evicted, once, without being run again. (Function calls ran inside the calling actor's
// object: evicted, the call was lost with its memory, and ran again from the start only when the actor's watchdog
// alarm restored it, ten seconds on.)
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
import { host } from "./shem-cloudflare.js"
// a long call, counting its runs (one isolate holds every object under Miniflare)
const Long = Fn.define("long9cf", { argument: { millis: Schema.Number }, result: Schema.String })
const long = Fn.implement(Long)(({ millis }) => Effect.suspend(() => {
  globalThis.__runs9 = (globalThis.__runs9 ?? 0) + 1
  return Effect.as(Effect.sleep(millis), "worked")
}))
const Job = Actor.define("job9cf", { make: { n: Schema.String }, methods: {
  run: { argument: { millis: Schema.Number }, result: Schema.String },
  result: { result: Schema.String } } })
const job = Actor.implement(Job)({
  state: Schema.String,
  on: { start: () => ({ state: "none" }), ended: { run: ({ outcome }) => ({ state: Exit.isSuccess(outcome) ? outcome.value : "failed" }) } },
  methods: {
    run: Method.implement(Job.methods.run)({ calls: { f: Call.one(Long) }, on: {
      start: ({ argument, request }) => [request.f(argument)],
      response: { f: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] } } }),
    result: ({ state, succeed }) => [succeed(state)]
  }
})
const hosted = host({ actors: [job], functions: long })
// /evict/<name>: the named object is evicted (state.abort); /runs: how many times the long call has started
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
    if (url.pathname === "/runs") return new Response(String(globalThis.__runs9 ?? 0))
    if (url.pathname.startsWith("/evict/")) {
      try { await env.SHEM.get(env.SHEM.idFromName(decodeURIComponent(url.pathname.slice("/evict/".length)))).fetch("https://shem/evict", { method: "POST", body: "{}" }) } catch {}
      return new Response("evicted")
    }
    return hosted.worker.fetch(request, env)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-t9-"))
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
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const post = async (path, body = "", headers = {}, ms = 10000) => {
  try { const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, headers, signal: AbortSignal.timeout(ms) }); return `${r.status} ${await r.text()}` }
  catch { return `no answer in ${ms / 1000} s` }
}
const key = 'arg:{"n":"a"}'
const saved = console.error
try {
  console.error = () => {}
  await check("ADV9-CF1 a long function call completes after its caller's object is evicted, run once", async () => {
    assert.equal(await post(`/job9cf/${encodeURIComponent(key)}/result`), '200 "none"')
    // the call starts (2 s), its caller answers the HTTP caller at once (fire and forget), and its object is evicted
    assert.equal(await post(`/job9cf/${encodeURIComponent(key)}/run`, '{"millis":2000}', { prefer: "respond-async" }), "202 null")
    await new Promise((r) => setTimeout(r, 400))
    assert.equal(await post("/runs"), "200 1", "the call has started")
    assert.equal(await post(`/evict/${encodeURIComponent(`job9cf/${key}`)}`), "200 evicted")
    // the call ends about 1.6 s from here, in its own object, and its answer wakes the caller's (restored); within 5 s
    let result = '200 "none"'
    const t0 = Date.now()
    while (result === '200 "none"' && Date.now() - t0 < 5000) {
      await new Promise((r) => setTimeout(r, 100))
      result = await post(`/job9cf/${encodeURIComponent(key)}/result`)
    }
    assert.equal(result, '200 "worked"', "the call did not complete within 5 s of its caller's eviction")
    assert.equal(await post("/runs"), "200 1", "the call ran again: it did not outlive its caller's object")
  })
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
