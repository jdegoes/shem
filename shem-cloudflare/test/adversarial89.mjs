// Adversarial regressions for the Cloudflare provider, pass 89, on Miniflare
// (as test/adversarial86.mjs). Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "miniflare"

const source = `
import { Effect } from "effect"
import { Harness, Model } from "shem"
import { serve } from "./shem-cloudflare.js"
// ADV89-CF1: shem/test/adversarial89.ts ADV89-1 on Cloudflare (the harness's bookkeeping, \`Harness.servedPrompt\`, is
// the core's): a failed prompt marks every steering index taken, those given before it started too. The model answers
// with the steering it saw, and fails for P2.
const model = Model.scripted((a) => {
  const last = a.messages.filter((m) => m.role === "user" && !m.text.startsWith("[steering]")).at(-1)
  const prompt = last && last.role === "user" ? last.text : ""
  const steering = a.messages.flatMap((m) => m.role === "user" && m.text.startsWith("[steering]") ? [m.text] : [])
  if (prompt === "P2") return Effect.fail("model failed")
  return Effect.as(Effect.sleep(prompt === "P1" ? "1500 millis" : "1 millis"), { text: prompt + " saw " + JSON.stringify(steering) })
})
const { ShemActor, worker } = serve({ actors: [Harness.native()], functions: model })
export { ShemActor }
export default worker
`
const out = join(mkdtempSync(join(tmpdir(), "shem-cf-adv89-")), "worker.mjs")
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
const call = async (actor, key, method, argument) => {
  const r = await mf.dispatchFetch("http://shem/call", { method: "POST", body: JSON.stringify({ actor, key, method, argument }) })
  return `${r.status} ${await r.text()}`
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

try {
  await check("ADV89-CF1 a failed prompt does not drop steering given before it started", async () => {
    const key = "upsert:" + JSON.stringify({ instructions: `x-${Date.now()}`, workspace: null })
    const p1 = call("harness", key, "prompt", { text: "P1" })        // its one model turn takes 1.5 s
    await sleep(500)
    assert.match(await call("harness", key, "steer", { text: "s1" }), /^200/)   // during P1's one (last) turn
    await sleep(100)
    const p2 = await call("harness", key, "prompt", { text: "P2" })  // starts while P1 runs (past s1), and fails
    assert.match(p2, /model failed/, `P2 fails: ${p2}`)
    const first = await p1
    assert.match(first, /P1 saw \[\]/, `P1's one turn saw no steering: ${first}`)
    const p3 = await call("harness", key, "prompt", { text: "P3" })
    assert.match(p3, /\[steering\] s1/, `no model turn saw the steering s1: P3 answered ${p3}`)
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
