// The mid-call bound on Cloudflare (`MID_CALL_BOUND`, `host`'s `midCallBound`), on Miniflare: a caller over HTTP whose
// function object is evicted mid-call, every reconnect then refused (answered with a body that fails at once, as a
// request cut off is), ends at its bound, counted from the loss: it hears interruption if it had elements of the call,
// or Unavailable (Unconfirmed, ran: 500 with its body) if it had none, as on Effect Cluster
// (code/shem-cluster/test/mid-call-bound.ts). (It kept trying for 40 tries or 10 minutes before decision 485.) The bound is the
// default here (60 s); reconnect-bounds.mjs RB-CF3 checks one set on `host`.
//
//   MCB-CF1  elements, then the object lost and never reached again: interruption, no sooner than the bound after the
//            eviction; how long past it, said.
//   MCB-CF2  no element (a call that streams nothing), the same: Unavailable Unconfirmed, ran, no sooner than the bound.
//   MCB-CF3  a `midCallBound` that is not a duration greater than zero and at most 15 minutes (`END_KEPT`, how long an
//            end is kept for a caller away) is refused by `host`, naming it.
//
// MCB-CF1 and MCB-CF2 run at once (about a minute). Each prints `ok - <name>` or `not ok - <name>`; any failure exits
// non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const BOUND = 60_000
const source = `
import { Effect, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Fn } from "shem"
import { host, MID_CALL_BOUND } from "./shem-cloudflare.js"
// (an element every 20 ms, for ever, or none (\`quiet\`), its run recorded)
const Many = Fn.define("manymcb", { argument: { id: Schema.String, quiet: Schema.Boolean }, emits: Schema.String, result: Schema.Number })
const many = Fn.implement(Many)(({ id, quiet }) => Ch.suspend(() => {
  const run = { id, yielded: 0 }
  ;(globalThis.__runsMcb ??= []).push(run)
  return Ch.fromAsyncIterable((async function* () {
    for (let i = 0; ; i++) { await new Promise((r) => setTimeout(r, 20)); if (quiet) continue; run.yielded = i + 1; yield String(i) }
  })(), (e) => e)
}))
const hosted = host({ actors: [], functions: many })
const objects = (globalThis.__objectsMcb ??= new Map())
const handles = (globalThis.__handlesMcb ??= new Map())
const refused = (globalThis.__refusedMcb ??= new Map())
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(state, env); this.cut = state }
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/evict") { this.cut.abort("evicted"); return new Response("evicted") }
    if (url.pathname === "/fncall") { const w = (await request.clone().json()).wire; objects.set(w.argument.id, this.cut.id.toString()); handles.set(w.handle, w.argument.id) }
    if (url.pathname === "/fnattach") {
      const id = handles.get((await request.clone().json()).handle)
      if (Date.now() < (refused.get(id) ?? 0)) return new Response(new ReadableStream({ start: (c) => c.error(new Error("cut off")) }))
    }
    return super.fetch(request)
  }
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === "/runs") return new Response(JSON.stringify(globalThis.__runsMcb ?? []))
    if (url.pathname === "/bound") return new Response(String(MID_CALL_BOUND))
    if (url.pathname === "/refusals") {
      const out = []
      for (const v of [0, -1, "soon", NaN, "16 minutes"]) { try { host({ actors: [], midCallBound: v }); out.push(String(v) + " taken") } catch (e) { out.push(String(e.message)) } }
      return Response.json(out)
    }
    if (url.pathname.startsWith("/refuse/")) { const [id, ms] = url.pathname.slice("/refuse/".length).split("/"); refused.set(id, Date.now() + Number(ms)); return new Response("refused") }
    if (url.pathname.startsWith("/evictfn/")) { try { await env.SHEM.get(env.SHEM.idFromString(objects.get(url.pathname.slice("/evictfn/".length)))).fetch("https://shem/evict", { method: "POST", body: "{}" }) } catch {} return new Response("evicted") }
    return hosted.worker.fetch(request, env)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-mcb-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: process.env.SHEM_CF_SRC ?? new URL("../src", import.meta.url).pathname, loader: "ts" },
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
/** A call of `id` (`quiet`: it streams nothing), its object evicted once its run is under way (`until`), every
 *  reconnect refused for an hour: its answer, and how long after the eviction was asked for it came. The caller's wait is limited to
 *  the bound and three minutes more: past that it is waiting for ever. */
const lostForGood = async (id, quiet, until) => {
  const answer = post("/fn/manymcb", JSON.stringify({ id, quiet }), BOUND + 180_000)
  const deadline = Date.now() + 30_000
  while (!(await until())) { if (Date.now() > deadline) throw new Error(`the control: its run did not get under way: ${JSON.stringify(await runs(id))}`); await sleep(50) }
  assert.equal((await post(`/refuse/${id}/3600000`)).text, "refused")
  // (stamped before the eviction is asked for: the caller may lose its object before the request's answer comes back,
  // so a stamp taken after it would count the bound from too late, 2026-12-16: 59997 ms)
  const evicted = Date.now()
  assert.equal((await post(`/evictfn/${id}`)).text, "evicted")
  const got = await answer
  return { got, took: Date.now() - evicted }
}
const saved = console.error
try {
  console.error = () => {}
  assert.equal(Number((await post("/bound")).text), BOUND, "MID_CALL_BOUND")
  const checks = [
    ["MCB-CF1 a caller that has had elements, its object then lost and never reached again, hears interruption at the mid-call bound, not before", async () => {
      const { got, took } = await lostForGood("some", false, async () => (await runs("some")).some((r) => r.yielded > 20))
      const lines = got.text.trim().split("\n")
      const elements = lines.filter((l) => l.includes('"element":')).length
      assert.ok(elements > 0, `the control: the caller had no element (${got.status}: ${got.text.slice(0, 200)})`)
      assert.match(lines.at(-1), /^\{"interrupted":true\}$/, `after ${elements} elements: ${got.status}: ${lines.at(-1).slice(0, 400)}`)
      assert.ok(took >= BOUND, `it gave up ${took} ms after the eviction, before its bound of ${BOUND} ms`)
      return `${elements} element(s); interrupted ${took} ms after the eviction, ${took - BOUND} ms past the bound`
    }],
    ["MCB-CF2 a caller that has had no element, its object then lost and never reached again, hears Unavailable, Unconfirmed, ran, at the mid-call bound, not before", async () => {
      const { got, took } = await lostForGood("none", true, async () => (await runs("none")).length > 0)
      const u = JSON.parse(got.text.trim().split("\n").at(-1)).unavailable
      assert.deepEqual([u?.kind, u?.name, u?.reason?._tag, u?.ran], ["function", "manymcb", "Unconfirmed", true], got.text.slice(0, 400))
      assert.ok(took >= BOUND, `it gave up ${took} ms after the eviction, before its bound of ${BOUND} ms`)
      return `Unavailable Unconfirmed, ran, ${took} ms after the eviction, ${took - BOUND} ms past the bound`
    }]
  ]
  await Promise.all(checks.map(async ([name, f]) => { try { const said = await f(); console.error = saved; report(`${name} (${said})`); console.error = () => {} } catch (e) { report(name, e) } }))
  const refusals = "MCB-CF3 a midCallBound that is not a duration greater than zero and at most 15 minutes is refused by host, naming it"
  try {
    const said = JSON.parse((await post("/refusals")).text)
    assert.equal(said.length, 5)
    for (const s of said) assert.match(s, /midCallBound .* is not a duration greater than zero and at most 15 minutes/, s)
    report(refusals)
  } catch (e) { report(refusals, e) }
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
