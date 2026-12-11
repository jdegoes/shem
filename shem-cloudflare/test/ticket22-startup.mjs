// Ticket 22, on Miniflare: a `functions` Layer that cannot be built (a `ShemProvider.remote` naming a function nothing
// implements, or a Layer that fails) is reported as the Worker starts, with the error memory reports when its program
// starts, not at the first call. `host` builds the Layer once in the module's global scope (where Cloudflare runs a
// Worker's startup, and where `wrangler` refuses a deploy that throws), so the Worker does not start. A Layer that
// cannot be built there (it waits on something asynchronous) is built on the first request instead, and every request
// is answered its error until it builds. (The Layer was built only in a function object, on its first call: the
// Worker started, served actors, and each call of the function ended interrupted, the error only logged.)
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "miniflare"
import * as Effect from "effect/Effect"
import * as Exit from "effect/Exit"
import * as Cause from "effect/Cause"
import * as Layer from "effect/Layer"
import * as Schema from "effect/Schema"
import * as Shem from "shem"

// the functions: the same on Cloudflare and on memory (each given `Effect`, `Layer`, `Schema` and Shem's modules)
const program = `
const Missing = Fn.define("missing22cf", { argument: Schema.Number, result: Schema.Number })
const Use = Fn.define("use22cf", { argument: Schema.Number, result: Schema.Number })
const use = Fn.implement(Use)((n) => Fn.client(Missing)(n))
const layers = {
  // a remote function nothing implements
  missing: use.pipe(Layer.provide(ShemProvider.remote({ functions: [Missing] }))),
  // the control: implemented
  present: use.pipe(Layer.provide(ShemProvider.remote({ functions: [Missing] })), Layer.provide(ShemProvider.register(Missing).pipe(Layer.provideMerge(Fn.implement(Missing)((n) => Effect.succeed(n + 1)))))),
  // a Layer that fails, and one that dies
  fails: use.pipe(Layer.provide(Layer.effectDiscard(Effect.fail(new Error("Broken22cf: no credentials"))))),
  dies: use.pipe(Layer.provide(Layer.effectDiscard(Effect.die(new Error("the functions Layer does not build"))))),
  // a remote function nothing implements, named after something asynchronous (not buildable in the global scope)
  later: use.pipe(Layer.provide(Layer.unwrap(Effect.as(Effect.sleep(1), ShemProvider.remote({ functions: [Missing] })))))
}
`
const memoryError = (which) => {
  const layers = new Function("Effect", "Layer", "Schema", "Fn", "ShemProvider", `${program}; return layers`)(Effect, Layer, Schema, Shem.Fn, Shem.ShemProvider)
  const exit = Effect.runSyncExit(Effect.scoped(Layer.build(layers[which].pipe(Layer.provideMerge(Shem.ShemProvider.memory)))))
  return exit
}
const dir = mkdtempSync(join(tmpdir(), "shem-cf-t22-"))
const worker = async (which) => {
  const source = `
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider } from "shem"
import { host } from "./shem-cloudflare.js"
${program}
const Echo = Actor.define("echo22cf", { methods: { echo: { argument: Schema.String, result: Schema.String } } })
const echo = Actor.implement(Echo)({ methods: { echo: ({ argument, succeed }) => [succeed(argument)] } })
const { ShemActor, worker } = host({ actors: [echo], functions: layers.${which} })
export { ShemActor }
export default worker
`
  const out = join(dir, `${which}.mjs`)
  await build({
    stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
    bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
    outfile: out, external: ["cloudflare:*"], logLevel: "error"
  })
  return new Miniflare({
    modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
    durableObjects: { SHEM: "ShemActor" }, handleRuntimeStdio: () => {}
  })
}
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
/** What starting the Worker and sending it one request comes to: its answer, or the error it would not start with. */
const firstRequest = async (which) => {
  const mf = await worker(which)
  try {
    const r = await mf.dispatchFetch("http://shem/echo22cf/arg%3A/echo", { method: "POST", body: '"hi"', signal: AbortSignal.timeout(10000) })
    return { status: r.status, text: await r.text() }
  } catch (e) { return { refused: String(e?.message ?? e) } }
  finally { await mf.dispose().catch(() => {}) }
}
const saved = console.error
try {
  console.error = () => {}
  await check("T22-CF1 a remote function nothing implements stops the Worker starting, with the error memory reports", async () => {
    const memory = memoryError("missing")
    assert.ok(Exit.isFailure(memory), "the control: memory fails")
    const expected = Cause.squash(memory.cause).message
    assert.match(expected, /Unavailable: the function missing22cf \(not registered/)
    const got = await firstRequest("missing")
    assert.ok("refused" in got, `the Worker started and answered: ${JSON.stringify(got)}`)
    assert.ok(got.refused.includes(expected), `the Worker's startup error is not memory's: ${got.refused} (memory: ${expected})`)
  })
  await check("T22-CF2 the control: with the function implemented, the Worker starts and serves", async () => {
    assert.ok(Exit.isSuccess(memoryError("present")))
    assert.deepEqual(await firstRequest("present"), { status: 200, text: '"hi"' })
  })
  await check("T22-CF3 a functions Layer that fails, or dies, stops the Worker starting, with memory's error", async () => {
    for (const which of ["fails", "dies"]) {
      const memory = memoryError(which)
      assert.ok(Exit.isFailure(memory), `the control: memory fails (${which})`)
      const squashed = Cause.squash(memory.cause)
      const expected = squashed.message
      const got = await firstRequest(which)
      assert.ok("refused" in got, `${which}: the Worker started and answered: ${JSON.stringify(got)}`)
      assert.ok(got.refused.includes(expected), `${which}: the Worker's startup error is not memory's: ${got.refused} (memory: ${expected})`)
    }
  })
  await check("T22-CF4 a Layer that cannot be built at startup (asynchronous) is built on the first request; until it builds, every request is answered its error", async () => {
    const memory = await Effect.runPromiseExit(Effect.scoped(Layer.build(new Function("Effect", "Layer", "Schema", "Fn", "ShemProvider", `${program}; return layers`)(Effect, Layer, Schema, Shem.Fn, Shem.ShemProvider).later.pipe(Layer.provideMerge(Shem.ShemProvider.memory)))))
    assert.ok(Exit.isFailure(memory), "the control: memory fails")
    const expected = Cause.squash(memory.cause).message
    const mf = await worker("later")
    try {
      for (const [path, body] of [["/echo22cf/arg%3A/echo", '"hi"'], ["/fn/use22cf", "1"], ["/call", JSON.stringify({ actor: "echo22cf", key: "arg:", method: "echo", argument: "hi" })]]) {
        const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(10000) })
        const text = await r.text()
        assert.equal(r.status, 500, `${path}: ${text}`)
        assert.ok(text.includes(expected), `${path} was not answered the Layer's error: ${text} (memory: ${expected})`)
      }
    } finally { await mf.dispose() }
  })
} finally { console.error = saved; rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
