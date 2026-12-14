// Adversarial regressions for the Cloudflare provider, pass 18, on Miniflare
// (as test/miniflare.mjs): bugs an adversarial read found (decision 200). The actors these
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
// ADV18-CF1: a functions Layer that fails to build. Cloudflare builds it lazily, in the caller's object,
// when the first function call is sent (functionContext); the rejected promise escapes send (the call is
// registered in calls but never started or answered), and the flush that sent it logs and stops. The
// actor's request is never answered: the external caller waits forever (as does every later call, the
// rejection being cached). Since ticket 22, the Layer is also built as the Worker starts, as memory builds it when its
// program starts: a Layer that fails stops the Worker starting, with its error, so no request waits on it at all.
const F = Fn.define("broken18cf", { argument: Schema.String, result: Schema.String })
const broken = Fn.implement(F)((s) => Effect.succeed("answered " + s)).pipe(Layer.provide(Layer.effectDiscard(Effect.die("the functions Layer does not build"))))
const Asker = Actor.define("asker18cf", { make: { run: Schema.String }, methods: { ask: { argument: Schema.String, result: Schema.String } } })
const asker = Actor.implement(Asker)({
  methods: {
    ask: Method.implement(Asker.methods.ask)({
      calls: { f: Call.one(F) },
      on: { start: ({ argument: state, request }) => [request.f(state)], response: { f: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : "the request failed")] } }
    })
  }
})
const { ShemActor, worker } = host({ actors: [asker], functions: broken })
export { ShemActor }
export default worker
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv18-")), "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: join(out, ".."), compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }, handleRuntimeStdio: () => {}
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const call = async (actor, key, method, argument) =>
  (await mf.dispatchFetch("http://shem/call", { method: "POST", body: JSON.stringify({ actor, key, method, argument }) })).text()
const within = (ms, p) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(`no answer within ${ms} ms`)), ms))])

try {
  await check("ADV18-CF1 an actor's function request is answered (not left waiting forever) when the functions Layer fails to build", async () => {
    // (the Worker does not start: the request is refused at once, with the Layer's error, ticket 22)
    const answer = await within(5000, call("asker18cf", `arg:${JSON.stringify({ run: `${Date.now()}` })}`, "ask", "x").then((text) => ({ text }), (e) => ({ refused: String(e?.message ?? e) })))
    assert.ok("refused" in answer && answer.refused.includes("the functions Layer does not build"), JSON.stringify(answer))
  })
} finally { await mf.dispose().catch(() => {}) }
process.exit(failed ? 1 : 0)
