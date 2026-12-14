// An actor's object evicted mid-call, on Miniflare: the actor restored from its snapshot goes on with the invocation,
// and its HTTP caller, reconnected, hears what the invocation answers from then on and its real end, as on Golem, where
// a recovered worker answers its caller, and as a receipt is re-attached. Elements are numbered from the invocation's
// start and kept, with the snapshot that answers each, until the caller acknowledges them: a caller away while one was
// answered is given it as it reconnects, so it hears the one invocation, each element once, as on every other provider.
// A caller that took its end leaves nothing kept for it. (The Worker answered the caller interrupted, 409, while the
// invocation went on in the restored object and ended there, answered to no one; later, a caller away while an element
// was answered heard the end without it; then it heard interruption, the element answered while it was away lost.)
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
const Long = Fn.define("longemc", { argument: { millis: Schema.Number }, result: Schema.String })
const long = Fn.implement(Long)(({ millis }) => Effect.suspend(() => {
  globalThis.__runsEmc = (globalThis.__runsEmc ?? 0) + 1
  return Effect.as(Effect.sleep(millis), "worked")
}))
const Job = Actor.define("jobemc", { make: { n: Schema.String }, methods: {
  run: { argument: { millis: Schema.Number }, result: Schema.String },
  steps: { argument: { millis: Schema.Number }, emits: Schema.Number, result: Schema.String } } })
const job = Actor.implement(Job)({
  methods: {
    // (its answer waits on the call)
    run: Method.implement(Job.methods.run)({ calls: { f: Call.one(Long) }, on: {
      start: ({ argument, request }) => [request.f(argument)],
      response: { f: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "failed")] } } }),
    // (an element before the call, one after, then the end)
    steps: Method.implement(Job.methods.steps)({ calls: { f: Call.one(Long) }, on: {
      start: ({ argument, request, emit }) => [emit(1), request.f(argument)],
      response: { f: ({ response, emit, succeed }) => [emit(2), succeed(Exit.isSuccess(response) ? response.value : "failed")] } } })
  }
})
const hosted = host({ actors: [job], functions: long })
// /evict/<name>: the named object is evicted (state.abort); /runs: how many times the long call has started;
// /refuse/<ms>: every reconnect (/reattach) refused for that long, answered with a body that fails at once, as a request
// cut off is; /keys/<name>: the named object's keys
const refusing = (globalThis.__refusingEmc ??= { until: 0 })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(state, env); this.cut = state }
  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === "/evict") { this.cut.abort("evicted"); return new Response("evicted") }
    if (path === "/keys") return Response.json([...(await this.cut.storage.list()).keys()])
    if (path === "/reattach" && Date.now() < refusing.until) return new Response(new ReadableStream({ start: (c) => c.error(new Error("cut off")) }))
    return super.fetch(request)
  }
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === "/runs") return new Response(String(globalThis.__runsEmc ?? 0))
    if (url.pathname.startsWith("/refuse/")) { refusing.until = Date.now() + Number(url.pathname.slice("/refuse/".length)); return new Response("refused") }
    if (url.pathname.startsWith("/keys/")) return env.SHEM.get(env.SHEM.idFromName(decodeURIComponent(url.pathname.slice("/keys/".length)))).fetch("https://shem/keys", { method: "POST", body: "{}" })
    if (url.pathname.startsWith("/evict/")) {
      try { await env.SHEM.get(env.SHEM.idFromName(decodeURIComponent(url.pathname.slice("/evict/".length)))).fetch("https://shem/evict", { method: "POST", body: "{}" }) } catch {}
      return new Response("evicted")
    }
    return hosted.worker.fetch(request, env)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-emc-"))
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
const post = async (path, body = "", ms = 10000) => {
  try { const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) }); return `${r.status} ${await r.text()}` }
  catch { return `no answer in ${ms / 1000} s` }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const saved = console.error
try {
  console.error = () => {}
  await check("EMC-CF1 an actor's object evicted mid-call: its caller hears the invocation's real end, the call it waited on run once", async () => {
    const key = encodeURIComponent('arg:{"n":"a"}')
    assert.equal(await post(`/jobemc/${key}/run`, '{"millis":100}'), '200 "worked"', "the control: not evicted")
    const answer = post(`/jobemc/${key}/run`, '{"millis":1500}')
    await sleep(400)
    assert.equal(await post("/runs"), "200 2", "the call has started")
    assert.equal(await post(`/evict/${encodeURIComponent('jobemc/arg:{"n":"a"}')}`), "200 evicted")
    assert.equal(await answer, '200 "worked"', "its caller did not hear the invocation's end")
    assert.equal(await post("/runs"), "200 2", "the call ran again")
  })
  await check("EMC-CF2 a method that streams, its object evicted mid-call: its caller hears each element once, then its end", async () => {
    const key = encodeURIComponent('arg:{"n":"b"}')
    const answer = post(`/jobemc/${key}/steps`, '{"millis":1500}')
    await sleep(400)
    assert.equal(await post(`/evict/${encodeURIComponent('jobemc/arg:{"n":"b"}')}`), "200 evicted")
    assert.equal(await answer, '200 {"element":1}\n{"element":2}\n{"result":"worked"}\n')
  })
  await check("EMC-CF3 an attach to a receipt, its object evicted mid-stream: attached again, it hears each element once, then the real end", async () => {
    const key = encodeURIComponent('arg:{"n":"c"}')
    const submitted = await post(`/jobemc/${key}/steps/receipts`, '{"millis":1500}')
    assert.match(submitted, /^20[02] /, submitted)
    const receipt = JSON.parse(submitted.slice(4))
    const answer = post(`/jobemc/${key}/steps/receipts/${encodeURIComponent(receipt.handle)}`)
    await sleep(400)
    assert.equal(await post(`/evict/${encodeURIComponent('jobemc/arg:{"n":"c"}')}`), "200 evicted")
    assert.equal(await answer, '200 {"element":1}\n{"element":2}\n{"result":"worked"}\n')
  })
  await check("EMC-CF4 a caller away while the restored actor answered an element is given it as it reconnects: each element once, then the end", async () => {
    const key = encodeURIComponent('arg:{"n":"d"}')
    const answer = post(`/jobemc/${key}/steps`, '{"millis":1500}')
    await sleep(400)
    assert.equal(await post("/refuse/3500"), "200 refused")
    assert.equal(await post(`/evict/${encodeURIComponent('jobemc/arg:{"n":"d"}')}`), "200 evicted")
    // (the call ends at 1.5 s, its answer wakes the restored actor, which answers element 2 and its end to no one; both
    // kept, and given to the caller as it reconnects)
    assert.equal(await answer, '200 {"element":1}\n{"element":2}\n{"result":"worked"}\n')
  })
  await check("EMC-CF5 a caller that took its end leaves nothing kept for it in the actor's object", async () => {
    const key = encodeURIComponent('arg:{"n":"e"}')
    assert.equal(await post(`/jobemc/${key}/steps`, '{"millis":100}'), '200 {"element":1}\n{"element":2}\n{"result":"worked"}\n')
    await sleep(500)
    const keys = JSON.parse((await post(`/keys/${encodeURIComponent('jobemc/arg:{"n":"e"}')}`)).slice(4))
    assert.deepEqual(keys.filter((k) => /^(cend|cexp|cel|cout):/.test(k)), [], `kept after its caller took it: ${JSON.stringify(keys)}`)
  })
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
