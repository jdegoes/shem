// Ends an earlier deploy kept are collected, on Miniflare. A kept end (`cend:<handle>`) written before ends had expiry
// marks has none (`cexp:<due>:<handle>`), and the alarm, which reads only marks, never reached it: it stayed for ever.
// An object now scans its kept ends once, a batch at a time from its alarm (which its first request after loading
// sets where such ends are left), deleting each past its 15-minute hold and marking each still held, then marks the scan
// done. (Planted here as the earlier deploy wrote them.)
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
import { Schema } from "effect"
import { Actor } from "shem"
import { host } from "./shem-cloudflare.js"
const Echo = Actor.define("echoes", { make: { n: Schema.String }, methods: { echo: { argument: Schema.String, result: Schema.String } } })
const echo = Actor.implement(Echo)({ methods: { echo: ({ argument, succeed }) => [succeed(argument)] } })
const hosted = host({ actors: [echo] })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(state, env); this.cut = state }
  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === "/evict") { this.cut.abort("evicted"); return new Response("evicted") }
    if (path === "/keys") return Response.json([...(await this.cut.storage.list()).keys()])
    // (kept ends as the earlier deploy wrote them: { at, text } with no expiry mark; \`ages\`: how long ago each was kept)
    if (path === "/plant") {
      const { ages } = await request.json()
      const entries = {}
      ages.forEach((age, i) => {
        const at = Date.now() - age, h = "ext-old-" + String(i).padStart(4, "0")
        entries["cend:" + h] = { at, text: JSON.stringify({ at, wire: { t: "end", handle: h, exit: { _tag: "Success", value: "x" }, toCaller: true } }) }
      })
      for (let i = 0, ks = Object.keys(entries); i < ks.length; i += 100) await this.cut.storage.put(Object.fromEntries(ks.slice(i, i + 100).map((k) => [k, entries[k]])))
      return new Response("planted")
    }
    return super.fetch(request)
  }
}
const object = (env, name) => env.SHEM.get(env.SHEM.idFromName(name))
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    const name = decodeURIComponent(url.searchParams.get("name") ?? "")
    if (url.pathname === "/plant") return object(env, name).fetch("https://shem/plant", { method: "POST", body: await request.text() })
    if (url.pathname === "/keys") return object(env, name).fetch("https://shem/keys", { method: "POST", body: "{}" })
    if (url.pathname === "/evict") { try { await object(env, name).fetch("https://shem/evict", { method: "POST", body: "{}" }) } catch {} return new Response("evicted") }
    return hosted.worker.fetch(request, env, ctx)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-es-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: process.env.SHEM_CF_SRC ?? new URL("../src", import.meta.url).pathname, loader: "ts" },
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const post = async (path, body = "") => { const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body }); return `${r.status} ${await r.text()}` }
const keys = async (name) => JSON.parse((await post(`/keys?name=${encodeURIComponent(name)}`)).slice(4))
const MIN = 60_000
const saved = console.error
try {
  console.error = () => {}
  await check("ES-CF1 an end an earlier deploy kept unmarked, past its hold, is collected once the object is next loaded; one still held is marked, and collected when due", async () => {
    const name = 'echoes/arg:{"n":"a"}'
    assert.equal(await post(`/echoes/${encodeURIComponent('arg:{"n":"a"}')}/echo`, '"hi"'), '200 "hi"')
    assert.equal(await post(`/plant?name=${encodeURIComponent(name)}`, JSON.stringify({ ages: [20 * MIN, 1 * MIN] })), "200 planted")
    assert.equal(await post(`/evict?name=${encodeURIComponent(name)}`), "200 evicted")
    // (loaded again by a call: its first request sets the alarm that scans)
    assert.equal(await post(`/echoes/${encodeURIComponent('arg:{"n":"a"}')}/echo`, '"again"'), '200 "again"')
    await sleep(1500)
    const ks = await keys(name)
    assert.deepEqual(ks.filter((k) => k.startsWith("cend:ext-old-")), ["cend:ext-old-0001"], `the old end past its hold was not collected: ${JSON.stringify(ks)}`)
    assert.equal(ks.filter((k) => /^cexp:\d+:ext-old-0001$/.test(k)).length, 1, `the old end still held was not marked: ${JSON.stringify(ks)}`)
    assert.ok(ks.includes("cendScanned"), `the scan was not marked done: ${JSON.stringify(ks)}`)
  })
  await check("ES-CF2 many unmarked ends (300, over two batches of the scan), all past their hold: every one collected", async () => {
    const name = 'echoes/arg:{"n":"b"}'
    assert.equal(await post(`/echoes/${encodeURIComponent('arg:{"n":"b"}')}/echo`, '"hi"'), '200 "hi"')
    assert.equal(await post(`/plant?name=${encodeURIComponent(name)}`, JSON.stringify({ ages: Array.from({ length: 300 }, () => 30 * MIN) })), "200 planted")
    assert.equal(await post(`/evict?name=${encodeURIComponent(name)}`), "200 evicted")
    assert.equal(await post(`/echoes/${encodeURIComponent('arg:{"n":"b"}')}/echo`, '"again"'), '200 "again"')
    await sleep(2500)
    const ks = await keys(name)
    assert.equal(ks.filter((k) => k.startsWith("cend:") || k.startsWith("cexp:")).length, 0, `left: ${ks.filter((k) => k.startsWith("cend:")).length} end(s)`)
  })
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
