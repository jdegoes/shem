// Adversarial regressions for the Cloudflare provider, pass 45, on Miniflare
// (as test/adversarial36.mjs). Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Schema } from "effect"
import { Actor, Call } from "shem"
import { host } from "./shem-cloudflare.js"
// ADV45-CF1: a triggered call carries its argument as plain JSON (host.ts \`plan\`, pass 44), not the callee's
// Schema JSON: an undefined field (Schema.UndefinedOr, null in the Schema's JSON) is dropped, the callee's
// decode reports a missing key, and the call never runs. TestRuntime runs it.
const Notes = Actor.define("notes45cf", { methods: { opt: { argument: { a: Schema.UndefinedOr(Schema.Number) } }, seen: { result: Schema.Array(Schema.String) } } })
const notes = Actor.implement(Notes)({
  state: Schema.Array(Schema.String), on: { start: () => ({ state: [] }) },
  methods: { opt: ({ state, argument }) => ({ state: [...state, "opt " + argument.a] }), seen: ({ state, succeed }) => [succeed(state)] }
})
const Sender = Actor.define("sender45cf", { methods: { go: {} } })
const sender = Actor.implement(Sender)({ calls: { opt: Call.one(Notes.methods.opt) }, methods: { go: ({ request, trigger }) => [trigger.opt({ a: undefined }, Actor.idFor(Notes)())] } })
const { ShemActor, worker } = host({ actors: [notes, sender] })
export { ShemActor }
export default worker
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv45-")), "worker.mjs")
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
  await check("ADV45-CF1 a triggered call with an undefined field runs, as on TestRuntime", async () => {
    const go = await post(`/sender45cf/${encodeURIComponent("arg:")}/go`)
    assert.equal(go.status, 200, go.text)
    await new Promise((r) => setTimeout(r, 300))
    const seen = await post(`/notes45cf/${encodeURIComponent("arg:")}/seen`)
    assert.deepEqual({ status: seen.status, text: seen.text }, { status: 200, text: '["opt undefined"]' })
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
