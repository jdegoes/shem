// Adversarial regressions for the Cloudflare provider, pass 30, on Miniflare
// (as test/adversarial27.mjs), decision 212. Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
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
// ADV30-CF1: an actor whose initial state does not encode (Schema.Int, on.start gives 0.5). Its first call that leaves
// the state as it is crashes its turn (the new state must encode) and is answered interrupted, as on memory;
// on Cloudflare the snapshot put after the wire throws, so the answer in the outbox never leaves.
const Half = Actor.define("half30cf", { methods: {
  get: { result: Schema.Number },
  set: { argument: Schema.Number, result: Schema.Number }
} })
const half = Actor.implement(Half)({
  state: Schema.Int, on: { start: () => ({ state: 0.5 }) },
  methods: {
    get: ({ state, succeed }) => [succeed(state)],
    set: ({ argument, succeed }) => ({ state: argument, do: [succeed(argument)] })
  }
})
const { ShemActor, worker } = host({ actors: [half] })
export { ShemActor }
export default worker
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv30-")), "worker.mjs")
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
  await check("ADV30-CF1 a call to an actor whose initial state does not encode, leaving the state as it is, is answered interrupted (409), as on memory", async () => {
    const at = `/half30cf/${encodeURIComponent("arg:")}`
    const get = await post(`${at}/get`)
    assert.deepEqual({ status: get.status, text: get.text }, { status: 409, text: '{"interrupted":true}' })
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
