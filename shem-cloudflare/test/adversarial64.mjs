// Adversarial regressions for the Cloudflare provider, pass 64, on Miniflare
// (as test/adversarial61.mjs). Each check prints `ok - <name>` or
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
// ADV64-CF1: an actor that drives itself (each kick triggers the next, \`request(self).kick().trigger()\`) until a
// stop arrives, or a cap. On memory a stop sent meanwhile lands within the burst (local.ts \`run\` yields after
// 100000 deliveries, and the stop's wire is queued then): about 50000 kicks of 100000. On Cloudflare the stop's
// request waits until the loop has run to its cap: every kick of the 100000 runs first (and with no cap, the stop
// would never land). Golem has the same gap (its agent delivers the wires it sends itself in one invocation).
const Spin = Actor.define("spin64cf", { make: { cap: Schema.Number }, methods: { kick: {}, stop: {}, count: { result: Schema.Number } } })
const spin = Actor.implement(Spin)({
  state: Schema.Struct({ n: Schema.Number, cap: Schema.Number, stopped: Schema.Boolean }),
  on: { start: ({ argument: { cap } }) => ({ state: { n: 0, cap, stopped: false } }) },
  calls: { nextKick: Call.one(Spin.methods.kick) },
  methods: {
    kick: ({ state, request, self, succeed, trigger }) => state.stopped || state.n >= state.cap ? [succeed()] : ({ state: { ...state, n: state.n + 1 }, do: [succeed(), trigger.nextKick(undefined, self)] }),
    stop: ({ state, succeed }) => ({ state: { ...state, stopped: true }, do: [succeed()] }),
    count: ({ state, succeed }) => [succeed(state.n)]
  }
})
const { ShemActor, worker } = host({ actors: [spin] })
export { ShemActor }
export default worker
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv64-")), "worker.mjs")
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
const post = async (path) => {
  const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST" })
  return `${r.status} ${await r.text()}`
}

try {
  await check("ADV64-CF1 a stop sent while an actor drives itself lands before the loop runs to its cap, as on memory", async () => {
    const cap = 100000
    const key = encodeURIComponent(`arg:${JSON.stringify({ cap })}`)
    assert.equal(await post(`/spin64cf/${key}/kick`), "200 null")
    const t0 = Date.now()
    assert.equal(await post(`/spin64cf/${key}/stop`), "200 null")
    const waited = Date.now() - t0
    const count = Number((await post(`/spin64cf/${key}/count`)).split(" ")[1])
    assert.ok(count < cap, `the stop waited ${waited} ms and landed after all ${count} kicks of ${cap}`)
  })
} finally {
  await mf.dispose()
}
process.exit(failed ? 1 : 0)
