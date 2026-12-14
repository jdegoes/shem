// Adversarial regressions for the Cloudflare provider, pass 10, on Miniflare
// (as test/miniflare.mjs): bugs an adversarial read found (decision 192). The actors these
// checks need are not in the sample application, so this file bundles a
// worker of its own (into the system's temporary directory) from the sources
// below. Each check prints `ok - <name>` or `not ok - <name>`; any failure
// exits non-zero.
import assert from "node:assert/strict"
import { cpSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

// ADV10-CF1: a second copy of shem (a library bundling its own, or a nested install): its
// implementations are hosted by this provider, which comes with the first copy
const here = fileURLToPath(new URL("..", import.meta.url))
const copy = tempDir(join(tmpdir(), "shem-cf-copy-"))
cpSync(join(here, "node_modules/shem/dist"), join(copy, "dist"), { recursive: true })
cpSync(join(here, "node_modules/shem/package.json"), join(copy, "package.json"))

const source = `
import { Layer, Schema } from "effect"
import { Actor } from "shem-second-copy"
import { host } from "./shem-cloudflare.js"
const Greeter = Actor.define("greeter10", { methods: { hi: { result: Schema.String } } })
const greeter = Actor.implement(Greeter)({ methods: { hi: ({ succeed }) => [succeed("hi")] } })
const { ShemActor, worker } = host({ actors: [greeter], functions: Layer.empty })
export { ShemActor }
export default worker
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv10-")), "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  alias: { "shem-second-copy": join(copy, "dist/src/shem/index.js") },
  nodePaths: [join(here, "node_modules")],   // one Effect for both copies
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const within = (ms, p) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms))])

await check("ADV10-CF1 an implementation made by a second copy of shem is hosted", async () => {
  const mf = new Miniflare({
    modules: true, scriptPath: out, modulesRoot: join(out, ".."), compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
    durableObjects: { SHEM: "ShemActor" }
  })
  try {
    const r = await within(5000, mf.dispatchFetch("http://shem/call", { method: "POST", body: JSON.stringify({ actor: "greeter10", key: "arg:", method: "hi" }) }))
    const text = (await r.text()).trim()
    assert.equal(text, '{"_tag":"Success","value":"hi"}', `the worker answered ${r.status}: ${text.slice(0, 300)}`)
  } finally { await mf.dispose() }
})
process.exit(failed ? 1 : 0)
