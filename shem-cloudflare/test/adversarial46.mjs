// Adversarial regressions for the Cloudflare provider, pass 46 (decision 228), on Miniflare
// (as test/adversarial36.mjs). Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "miniflare"

const source = `
import { Schema } from "effect"
import { Actor, Call, Mode } from "shem"
import { host } from "./shem-cloudflare.js"
// ADV46-CF1: a request still waiting to open (host.ts \`process\`'s queue) is sent if SOME node is at its requester's
// path. One turn makes request a and enters mode x (1), whose start makes request r. a's opening turn emits, and
// the parent re-enters x (2): x (1) is replaced at the same path, yet its request r (n = 1) is still sent, and opens
// under x (2), which never made it.
const Hits = Actor.define("hits46cf", { methods: { hit: { argument: { n: Schema.Number } }, log: { result: Schema.Array(Schema.Number) } } })
const hits = Actor.implement(Hits)({
  state: Schema.Array(Schema.Number), on: { start: () => ({ state: [] }) },
  methods: { hit: ({ state, argument }) => ({ state: [...state, argument.n] }), log: ({ state, succeed }) => [succeed(state)] }
})
const X = Mode.make({
  argument: Schema.Number, state: Schema.Number,
  calls: { r: Call.many(Hits.methods.hit) },
  on: { start: ({ argument, request }) => { const state = ((n) => n)(argument); return { state, do: [request.r({ n: state }, Actor.idFor(Hits)())] } } }
})
const Again = Actor.define("again46cf", { methods: { go: {} } })
const again = Actor.implement(Again)({
  calls: { a: Call.one(Call.handled(Hits.methods.log, { emit: Schema.Number, on: { start: ({ emit }) => [emit(2)] } })) },
  modes: { x: X },
  methods: { go: ({ request, enter }) => [request.a(undefined, Actor.idFor(Hits)()), enter("x", 1)] },
  on: { emitted: { a: ({ enter, element }) => [enter("x", element)] } }
})
const { ShemActor, worker } = host({ actors: [hits, again] })
export { ShemActor }
export default worker
`
const out = join(mkdtempSync(join(tmpdir(), "shem-cf-adv46-")), "worker.mjs")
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
  await check("ADV46-CF1 a request made by a mode replaced before the request opens is not sent", async () => {
    const go = await post(`/again46cf/${encodeURIComponent("arg:")}/go`)
    assert.equal(go.status, 200, go.text)
    await new Promise((r) => setTimeout(r, 300))
    const log = await post(`/hits46cf/${encodeURIComponent("arg:")}/log`)
    assert.deepEqual({ status: log.status, text: log.text }, { status: 200, text: "[2]" })
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
