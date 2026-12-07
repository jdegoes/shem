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
import { Actor, Child } from "shem"
import { serve } from "./shem-cloudflare.js"
// ADV46-CF1: a request still waiting to open (host.ts \`step\`'s queue) is sent if SOME node is at its requester's
// path. One turn makes request a and enters mode x (1), whose start makes request r. a's opening turn emits, and
// the parent re-enters x (2): x (1) is replaced at the same path, yet its request r (n = 1) is still sent, and opens
// under x (2), which never made it.
const Hits = Actor.define("hits46cf", { methods: { hit: { argument: { n: Schema.Number } }, log: { result: Schema.Array(Schema.Number) } } })
const hits = Actor.implement(Hits)({
  state: Schema.Array(Schema.Number), init: () => [],
  methods: { hit: ({ state, argument }) => ({ state: [...state, argument.n] }), log: ({ state, succeed }) => [succeed(state)] }
})
const X = Child.mode({
  argument: Schema.Number, state: Schema.Number, init: (n) => n,
  children: { r: Child.many(Hits.methods.hit) },
  on: { start: ({ state, call }) => [call("r", { n: state }, Actor.upsert(Hits)())] }
})
const Again = Actor.define("again46cf", { methods: { go: {} } })
const again = Actor.implement(Again)({
  children: {
    a: Child.one(Child.request(Hits.methods.log, { emit: Schema.Number, on: { start: ({ emit }) => [emit(2)] } })),
    m: Child.modes({ x: X })
  },
  methods: { go: ({ call, enter }) => [call("a", undefined, Actor.upsert(Hits)()), enter("m", "x", 1)] },
  on: { yielded: { a: ({ enter, input }) => [enter("m", "x", input.value)] } }
})
const { ShemActor, worker } = serve({ actors: [hits, again] })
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
    const go = await post(`/again46cf/${encodeURIComponent("upsert:")}/go`)
    assert.equal(go.status, 200, go.text)
    await new Promise((r) => setTimeout(r, 300))
    const log = await post(`/hits46cf/${encodeURIComponent("upsert:")}/log`)
    assert.deepEqual({ status: log.status, text: log.text }, { status: 200, text: "[2]" })
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
