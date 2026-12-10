// Adversarial regressions for the Cloudflare provider, pass 36, on Miniflare
// (as test/adversarial30.mjs), decision 218. Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "miniflare"

const source = `
import { Schema, Exit } from "effect"
import { Actor, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
// ADV36-CF1: an actor creates an actor whose init throws. The creation completes with the new id (the host
// completes it), and a call to that id is answered interrupted (409) on memory, SQLite and Cluster (a recorded
// creation, decision 217). On Cloudflare the created object never stored a host, so the call is 404.
const Thr = Actor.define("thr36cf", { make: { n: Schema.Number }, methods: { get: { result: Schema.Number } } })
const thr = Actor.implement(Thr)({ state: Schema.Number, on: { start: ({ argument }) => ({ state: (() => { throw new Error("no") })(argument) }) }, methods: { get: ({ state, succeed }) => [succeed(state)] } })
const Maker = Actor.define("maker36cf", { methods: { make: { result: Schema.String } } })
const maker = Actor.implement(Maker)({
  methods: {
    make: Method.implement(Maker.methods.make)({
      calls: { c: Call.one(Actor.create(Thr)) },
      on: {
        start: ({ request }) => [request.c({ n: 1 })],
        response: { c: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value.key : "not created")] }
      }
    })
  }
})
const { ShemActor, worker } = host({ actors: [thr, maker] })
export { ShemActor }
export default worker
`
const out = join(mkdtempSync(join(tmpdir(), "shem-cf-adv36-")), "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: join(out, ".."), compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const post = async (path, body) => {
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), 3000)
  try {
    const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", signal: ac.signal, ...(body === undefined ? {} : { body }) })
    return { status: r.status, text: await r.text() }
  } catch (e) { return { status: "timeout", text: String(e?.message ?? e) } } finally { clearTimeout(t) }
}

try {
  await check("ADV36-CF1 a call to an actor-created actor whose init throws is answered interrupted (409), as on memory and Cluster, not 404", async () => {
    const made = await post(`/maker36cf/${encodeURIComponent("arg:")}/make`)
    assert.equal(made.status, 200, made.text)
    const key = JSON.parse(made.text)
    assert.ok(key.startsWith("create:"), made.text)
    const get = await post(`/thr36cf/${encodeURIComponent(key)}/get`)
    assert.deepEqual({ status: get.status, text: get.text }, { status: 409, text: '{"interrupted":true}' })
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
