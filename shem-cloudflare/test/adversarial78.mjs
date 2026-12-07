// Adversarial regressions for the Cloudflare provider, pass 78, on Miniflare
// (as test/adversarial64.mjs). Each check prints `ok - <name>` or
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
// ADV78-CF2: a stopping turn's \`succeed\` whose value its method's Schema refuses (1.5 for a Schema.Int result) is
// encoded by the host for the whole turn that removes the node (host.ts \`plan\` → \`endOn\`), outside what the
// engine's \`remove\` contains (decision 260): the root's \`kill\` that interrupts the invocation crashes and is
// undone (409), every time, and the invocation stays, its caller never answered. (shem/test/adversarial78.ts
// ADV78-2 on memory and TestRuntime.)
const Stuck = Actor.define("stuck78cf", { methods: { go: { result: Schema.Int }, kill: { result: Schema.Number } } })
const stuck = Actor.implement(Stuck)({
  methods: {
    go: Child.invocation(Stuck.methods.go, { on: { stopping: ({ succeed }) => [succeed(1.5)] } }),
    kill: ({ serving, interrupt, succeed }) => [...Object.values(serving.go).map((h) => interrupt(h)), succeed(Object.keys(serving.go).length)]
  }
})
const { ShemActor, worker } = serve({ actors: [stuck] })
export { ShemActor }
export default worker
`
const out = join(mkdtempSync(join(tmpdir(), "shem-cf-adv78-")), "worker.mjs")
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
const post = async (path, ms = 5000) => {
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), ms)
  try {
    const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", signal: ac.signal })
    return `${r.status} ${await r.text()}`
  } catch (e) { return "waiting" } finally { clearTimeout(t) }
}

try {
  await check("ADV78-CF2 a stopping succeed whose value does not encode is that node's defect: the removal goes on", async () => {
    const key = encodeURIComponent("upsert:")
    const go = post(`/stuck78cf/${key}/go`, 4000)
    await new Promise((r) => setTimeout(r, 500))
    const k1 = await post(`/stuck78cf/${key}/kill`)
    const k2 = await post(`/stuck78cf/${key}/kill`)
    assert.deepEqual({ go: (await go).split(" ")[0], k1, k2 }, { go: "409", k1: "200 1", k2: "200 0" })
  })
} finally {
  await mf.dispose()
}
process.exit(failed ? 1 : 0)
