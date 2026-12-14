// Adversarial regressions for the Cloudflare provider, pass 20, on Miniflare
// (as test/miniflare.mjs): bugs an adversarial read found (decision 202). The actors these
// checks need are not in the sample application, so this file bundles a
// worker of its own (into the system's temporary directory) from the sources
// below. Each check prints `ok - <name>` or `not ok - <name>`; any failure
// exits non-zero.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Schema } from "effect"
import { Actor } from "shem"
import { host } from "./shem-cloudflare.js"
// ADV20-CF1: a key that is neither an argument key nor a created id ("foo") names no actor. Http.handler
// (memory, SQLite, Cluster) answers it 404 ("no such actor": provider.start fails), and so does this
// Worker for a created id never created; but ShemActor.call checks only the "create:" prefix, so "foo"
// goes on to deliver, load() finds no host, and the caller hears interruption: 409 (Http.provider: an
// interruption, not a defect), or a 200 NDJSON stream ending interrupted for a streaming method.
const Plain = Actor.define("plain20cf", { methods: { go: { result: Schema.Number }, tick: { emits: Schema.Number, result: Schema.Number } } })
const plain = Actor.implement(Plain)({ methods: { go: ({ succeed }) => [succeed(1)], tick: ({ succeed }) => [succeed(1)] } })
const { ShemActor, worker } = host({ actors: [plain] })
export { ShemActor }
export default worker
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv20-")), "worker.mjs")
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
  const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", ...(body === undefined ? {} : { body }) })
  return { status: r.status, text: await r.text() }
}

try {
  await check("ADV20-CF1 a key that names no actor (neither arg: nor create:) answers 404 on the Worker's routes, as Http.handler answers", async () => {
    const http = await post("/plain20cf/foo/go")
    assert.equal(http.status, 404, `POST /plain20cf/foo/go answered ${http.status} ${http.text.trim()}`)
    const streamed = await post("/plain20cf/foo/tick")
    assert.equal(streamed.status, 404, `POST /plain20cf/foo/tick answered ${streamed.status} ${streamed.text.trim()}`)
    const call = await post("/call", JSON.stringify({ actor: "plain20cf", key: "foo", method: "go" }))
    assert.equal(call.status, 404, `POST /call { key: "foo" } answered ${call.status} ${call.text.trim()}`)
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
