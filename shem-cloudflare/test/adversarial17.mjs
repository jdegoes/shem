// Adversarial regressions for the Cloudflare provider, pass 17, on Miniflare
// (as test/miniflare.mjs): bugs an adversarial read found (decision 199). The actors these
// checks need are not in the sample application, so this file bundles a
// worker of its own (into the system's temporary directory) from the sources
// below. Each check prints `ok - <name>` or `not ok - <name>`; any failure
// exits non-zero.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Effect, Layer, Schema, Exit } from "effect"
import { Actor, Fn, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
// ADV17-CF1: two definitions of one function name, both implemented and merged into the functions'
// Layer (the types see both; the merge keeps the last): an actor requesting the first is answered by
// the second's implementation (decision 198 refuses this on the core host, ShemProvider.host, and in
// Fn.client; Cloudflare's host does neither)
const T1 = Fn.define("twin17cf", { argument: Schema.String, result: Schema.String })
const T2 = Fn.define("twin17cf", { argument: Schema.String, result: Schema.String, error: Schema.Literal("nope") })
const impl1 = Fn.implement(T1)((s) => Effect.succeed("twin1 answered " + s))
const impl2 = Fn.implement(T2)((s) => Effect.succeed("twin2 answered " + s))
const Asker = Actor.define("asker17cf", { make: { run: Schema.String }, methods: { ask: { argument: Schema.String, result: Schema.String } } })
const asker = Actor.implement(Asker)({
  methods: {
    ask: Method.implement(Asker.methods.ask)({
      calls: { f: Call.one(T1) },
      on: { start: ({ argument: state, request }) => [request.f(state)], response: { f: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "not ok")] } }
    })
  }
})
let refused = "no"
let hosted
try { hosted = host({ actors: [asker], functions: Layer.mergeAll(impl1, impl2) }) } catch (e) { refused = String(e?.message ?? e) }
export const ShemActor = hosted?.ShemActor ?? class { async fetch() { return new Response(JSON.stringify({ refused }), { status: 500 }) } }
export default hosted?.worker ?? { fetch: () => new Response(JSON.stringify({ refused }), { status: 500 }) }
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv17-")), "worker.mjs")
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

try {
  await check("ADV17-CF1 an actor requesting one definition of a function name does not run another definition's implementation of it", async () => {
    const answer = (await call("asker17cf", `arg:${JSON.stringify({ run: `${Date.now()}` })}`, "ask", "x")).trim()
    assert.ok(!answer.includes("twin2 answered"), `the actor's request was answered by the other definition's implementation: ${answer}`)
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
