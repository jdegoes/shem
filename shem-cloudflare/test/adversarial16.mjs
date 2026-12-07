// Adversarial regressions for the Cloudflare provider, pass 16, on Miniflare
// (as test/miniflare.mjs): bugs an adversarial read found (decision 198). The actors these
// checks need are not in the sample application, so this file bundles a
// worker of its own (into the system's temporary directory) from the sources
// below. Each check prints `ok - <name>` or `not ok - <name>`; any failure
// exits non-zero.
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "miniflare"

const source = `
import { Effect, Schema } from "effect"
import { Actor, Child, Fn } from "shem"
import { serve } from "./shem-cloudflare.js"
// ADV16-CF1: a root child keyed "constructor" whose done handler crashes (host.ts crashed reads
// this.incoming[p[1]]?.path[0], and this.incoming["constructor"] is Object)
const Up = Fn.define("up16cf", { argument: Schema.String, result: Schema.String })
const up = Fn.implement(Up)((s) => Effect.succeed(s.toUpperCase()))
const Crashy = Actor.define("crashy16cf", { make: { run: Schema.String }, methods: { go: { argument: Schema.String }, count: { result: Schema.Number } } })
const crashy = Actor.implement(Crashy)({
  children: { up: Child.many(Up) },
  methods: {
    go: ({ argument, call }) => [call("up", argument, { key: argument })],
    count: ({ children, succeed }) => [succeed(Object.keys(children.up).length)]
  },
  on: { done: { up: () => { throw new Error("the done handler crashes") } } }
})
const { ShemActor, worker } = serve({ actors: [crashy], functions: up })
export { ShemActor }
export default worker
`
const out = join(mkdtempSync(join(tmpdir(), "shem-cf-adv16-")), "worker.mjs")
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
const call = async (actor, key, method, argument) =>
  (await mf.dispatchFetch("http://shem/call", { method: "POST", body: JSON.stringify({ actor, key, method, argument }) })).text()
const leftAfterCrash = async (key, child) => {
  await call("crashy16cf", key, "go", child)
  await new Promise((r) => setTimeout(r, 300))
  return (await call("crashy16cf", key, "count")).trim()
}

try {
  await check("ADV16-CF1a (control) a root child keyed \"a\" whose done handler crashes is removed", async () => {
    assert.equal(await leftAfterCrash(`upsert:${JSON.stringify({ run: `${Date.now()}a` })}`, "a"), '{"_tag":"Success","value":0}')
  })
  await check("ADV16-CF1b a root child keyed \"constructor\" whose done handler crashes is removed", async () => {
    assert.equal(await leftAfterCrash(`upsert:${JSON.stringify({ run: `${Date.now()}b` })}`, "constructor"), '{"_tag":"Success","value":0}', "the child keyed constructor is still in the tree")
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
