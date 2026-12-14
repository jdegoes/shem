// Adversarial regressions for the Cloudflare provider, pass 4, on Miniflare
// (as test/miniflare.mjs): bugs an adversarial read found (decision 186). The actors these checks need are not in the sample
// application, so this file bundles a worker of its own (into the system's
// temporary directory) from the sources below. Each check prints `ok - <name>`
// or `not ok - <name>`; any failure exits non-zero.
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
const Halver = Actor.define("halver", { methods: { half: { result: Schema.Number }, get: { result: Schema.Number } } })
const halver = Actor.implement(Halver)({
  state: Schema.Int, on: { start: () => ({ state: 3 }) },
  methods: {
    half: ({ state, succeed }) => ({ state: state / 2, do: [succeed(state / 2)] }),
    get: ({ state, succeed }) => [succeed(state)]
  }
})
const { ShemActor, worker } = host({ actors: [halver] })
export { ShemActor }
export default worker
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv4-")), "worker.mjs")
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
const within = (ms, p) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms))])
const call = async (actor, key, method, argument) =>
  mf.dispatchFetch("http://shem/call", { method: "POST", body: JSON.stringify({ actor, key, method, argument }) })

try {
  // A turn is atomic (an output that does not encode changes nothing; its invocation ends as
  // interrupted). A new state that does not encode (1.5 for a Schema.Int) is committed by the
  // turn, and only storing the snapshot throws: the delivery rejects before the object takes
  // the turn's outbox, so the caller's answer is not sent, and the external call waits.
  await check("ADV4-CF1 a turn whose new state does not encode answers its caller", async () => {
    assert.equal((await within(3000, call("halver", "arg:", "get", undefined).then((x) => x.text()))).trim(), '{"_tag":"Success","value":3}', "the actor answers")
    const r = await within(3000, call("halver", "arg:", "half", undefined).then((x) => x.text()))
    assert.ok(!r.includes('"Success"'), `half (state 1.5 for an Int) answered ${r}`)
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
