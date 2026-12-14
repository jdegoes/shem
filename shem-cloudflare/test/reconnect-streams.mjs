// A streaming function's caller over HTTP whose function object is evicted mid-call reconnects, on Miniflare, and
// never hears a wrong answer: exactly one run's elements, each once, then that run's end; or, where it cannot (the run it
// had elements from was lost, and the call ran again: a run again need not answer the same, an LLM's stream does not),
// interruption, the call going on to its end. A caller that had no element yet, reconnecting while the call runs again
// (from the object's watchdog alarm), is given that run's elements so far first, then the rest. A caller that took its
// end leaves nothing kept for it. (A reconnecting caller dropped the elements answered while it was away, and skipped
// as many of a run again as it had had of the first: the audit's probe heard element 1, then the end, element 2 gone;
// every caller's end stayed in storage for 15 minutes.)
//
// The checks run at once. Each prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { isDeepStrictEqual } from "node:util"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const worker = `
import { Effect, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Fn } from "shem"
import { host } from "./shem-cloudflare.js"
// (element 1 after \`first\` ms, element 2 \`gap\` ms later, then its end)
const Two = Fn.define("tworc", { argument: { id: Schema.String, first: Schema.Number, gap: Schema.Number }, emits: Schema.Number, result: Schema.String })
const two = Fn.implement(Two)(({ id, first, gap }) => Ch.suspend(() => {
  const run = { id, done: false, yielded: 0 }
  ;(globalThis.__runsRs ??= []).push(run)
  return Ch.fromAsyncIterable((async function* () {
    await new Promise((r) => setTimeout(r, first)); run.yielded = 1; yield 1
    await new Promise((r) => setTimeout(r, gap)); yield 2
    run.done = true
    return "slept"
  })(), (e) => e)
}))
const Plain = Fn.define("plainrc", { argument: { id: Schema.String }, result: Schema.String })
const plain = Fn.implement(Plain)(({ id }) => Effect.succeed(id))
const hosted = host({ actors: [], functions: Layer.mergeAll(two, plain) })
// (by the id a call's argument names: its function object, and until when a reconnect to it is refused, answered with a
// body that fails at once, as a request cut off is)
const objects = (globalThis.__objectsRs ??= new Map())
const handles = (globalThis.__handlesRs ??= new Map())
const refused = (globalThis.__refusedRs ??= new Map())
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(state, env); this.cut = state }
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/evict") { this.cut.abort("evicted"); return new Response("evicted") }
    if (url.pathname === "/keys") return Response.json([...(await this.cut.storage.list()).keys()])
    if (url.pathname === "/fncall") { const w = (await request.clone().json()).wire; objects.set(w.argument.id, this.cut.id.toString()); handles.set(w.handle, w.argument.id) }
    if (url.pathname === "/fnattach") {
      const id = handles.get((await request.clone().json()).handle)
      if (Date.now() < (refused.get(id) ?? 0)) return new Response(new ReadableStream({ start: (c) => c.error(new Error("cut off")) }))
    }
    return super.fetch(request)
  }
}
const toObject = (env, id, path) => env.SHEM.get(env.SHEM.idFromString(objects.get(id))).fetch("https://shem" + path, { method: "POST", body: "{}" })
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === "/runs") return new Response(JSON.stringify(globalThis.__runsRs ?? []))
    if (url.pathname.startsWith("/refuse/")) { const [id, ms] = url.pathname.slice("/refuse/".length).split("/"); refused.set(id, Date.now() + Number(ms)); return new Response("refused") }
    if (url.pathname.startsWith("/evictfn/")) { try { await toObject(env, url.pathname.slice("/evictfn/".length), "/evict") } catch {} return new Response("evicted") }
    if (url.pathname.startsWith("/keys/")) return toObject(env, url.pathname.slice("/keys/".length), "/keys")
    return hosted.worker.fetch(request, env)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-rs-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: worker, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const report = (name, e) => {
  if (e === undefined) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const post = async (path, body = "", ms = 10000) => {
  const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) })
  return { status: r.status, text: await r.text() }
}
const runs = async (id) => JSON.parse((await post("/runs")).text).filter((r) => r.id === id)
/** A call of `id` whose function object is evicted `at` ms in, every reconnect refused for `refuse` ms. */
const cutOff = async (id, argument, at, refuse) => {
  const answer = post("/fn/tworc", JSON.stringify({ id, ...argument }), 120000)
  await sleep(at)
  assert.equal((await post(`/refuse/${id}/${refuse}`)).text, "refused")
  assert.equal((await post(`/evictfn/${id}`)).text, "evicted")
  return answer
}
const saved = console.error
try {
  console.error = () => {}
  const checks = [
    ["RS-CF1 the audit's probe: evicted after element 1, the call run again by the alarm while its caller is away: the caller hears element 1, then interruption, never the other run's end without element 2", async () => {
      // (evicted once the run has yielded element 1, with element 2 4 s later: a fixed 300 ms wait, with element 2 at
      // 800 ms, was outrun on a loaded machine, element 2 and the end coming before the eviction)
      const answer = post("/fn/tworc", JSON.stringify({ id: "probe", first: 0, gap: 4000 }), 120000)
      for (const until = Date.now() + 10000; !((await runs("probe"))[0]?.yielded >= 1);) {
        assert.ok(Date.now() < until, "the run yielded no element in 10 s"); await sleep(20)
      }
      await sleep(100)
      assert.equal((await post("/refuse/probe/15000")).text, "refused")
      assert.equal((await post("/evictfn/probe")).text, "evicted")
      const got = await answer
      assert.deepEqual(got, { status: 200, text: '{"element":1}\n{"interrupted":true}\n' })
      let done = []
      for (const until = Date.now() + 20000; !isDeepStrictEqual(done, [false, true]) && Date.now() < until; await sleep(50)) done = (await runs("probe")).map((r) => r.done)
      assert.deepEqual(done, [false, true], "the call did not go on to its end")
    }],
    ["RS-CF2 evicted before its first element, reconnecting while the call runs again: the caller is given that run's elements so far, then the rest, each once, then its end", async () => {
      // (run again from the alarm about 10 s in, its element 1 at 12 s and element 2 at 20 s; the caller reconnects at
      // about 16.4 s, between them; element 1 at 2 s, not 300 ms, so that a loaded machine still evicts before it)
      const got = await cutOff("midrun", { first: 2000, gap: 8000 }, 100, 12000)
      assert.deepEqual(got, { status: 200, text: '{"element":1}\n{"element":2}\n{"result":"slept"}\n' })
      assert.deepEqual((await runs("midrun")).map((r) => r.done), [false, true])
    }],
    ["RS-CF3 a caller that took its end leaves nothing kept for it in its function object", async () => {
      assert.deepEqual(await post("/fn/plainrc", JSON.stringify({ id: "taken" })), { status: 200, text: '"taken"' })
      await sleep(500)
      const keys = JSON.parse((await post("/keys/taken")).text)
      assert.deepEqual(keys.filter((k) => /^(cend|cexp|cel|cout):/.test(k)), [], `kept after its caller took it: ${JSON.stringify(keys)}`)
    }]
  ]
  await Promise.all(checks.map(async ([name, f]) => { try { await f(); report(name) } catch (e) { report(name, e) } }))
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
