// A bad `Trigger-At` is refused first on every POST to the Cloudflare Worker, on Miniflare, as core's `Http.handler`
// refuses it (shem/src/shem/Http.ts, `Http.parseRfc3339`): 400 before the path is read, so before a `/fn/` request
// waits for a functions Layer still building, before a Layer that failed is answered 500, and on the Worker's own
// `POST /call` route. A good one is read only on a function's route and an actor method's, as there (ignored on creation and receipts): `POST /call` is
// an actor method's route, so a good `Trigger-At` there keeps the call for its time (202, `Preference-Applied`, the
// time echoed; 400 for a method that streams), and `Prefer: respond-async` alone triggers it now. (A `/fn/` request with `Trigger-At: soon` waited 30 s for a Layer still building and was answered 503, or
// 500 for a Layer that failed; `POST /call` never read the header, and ran a call with `Trigger-At` now.)
//
// TAF-CF1's bound is derived from its claim, that the refusal did not wait on the Layer: the slowest of the controls
// before it in the same run (POST /call refused for the same header, which needs no Layer) plus their spread (ticket
// 326; a fixed 3 s stood for it, and a refusal answered in 3154 ms on a loaded machine failed it). Its mutant
// (`trigger-at-first-mutants.mjs`, `refusal-after-layer`): a /fn/ request's Trigger-At refused only after the Layer's
// wait; TAF-CF1 says "it waited on the functions Layer".
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const dir = tempDir(join(tmpdir(), "shem-cf-taf-"))
// (`SHEM_TAF_SRC`: the provider's source folder to bundle, test/trigger-at-first-mutants.mjs's copies; else ../src)
const src = process.env.SHEM_TAF_SRC ?? new URL("../src", import.meta.url).pathname
console.log(`# bundled from ${src}`)
const worker = async (which) => {
  const source = `
import { Effect, Layer, Schema } from "effect"
import { Actor, Fn, ShemProvider } from "shem"
import { host } from "./shem-cloudflare.js"
const Use = Fn.define("usetaf", { argument: Schema.Number, result: Schema.Number })
const use = Fn.implement(Use)((n) => Effect.succeed(n + 1))
const layers = {
  // a Layer that never finishes building (built on the first /fn/ request: it waits on something asynchronous)
  never: use.pipe(Layer.provide(Layer.unwrap(Effect.never))),
  // a Layer whose build, deferred to a request, fails
  later: use.pipe(Layer.provide(Layer.unwrap(Effect.as(Effect.sleep(1), Layer.effectDiscard(Effect.fail(new Error("Broken: no credentials"))))))),
  // the control: one that builds
  good: use
}
// (each bump records its argument; \`ticks\` streams)
const Tally = Actor.define("tallytaf", { methods: {
  bump: { argument: Schema.String, result: Schema.Number },
  seen: { result: Schema.Array(Schema.String) },
  ticks: { emits: Schema.Number, result: Schema.String } } })
const tally = Actor.implement(Tally)({
  state: Schema.Array(Schema.String), on: { start: () => ({ state: [] }) },
  methods: {
    bump: ({ argument, state, succeed }) => ({ state: [...state, argument], do: [succeed(state.length + 1)] }),
    seen: ({ state, succeed }) => [succeed(state)],
    ticks: ({ emit, succeed }) => [emit(1), succeed("done")]
  }
})
const { ShemActor, worker } = host({ actors: [tally], functions: layers.${which} })
export { ShemActor }
export default worker
`
  const out = join(dir, `${which}.mjs`)
  await build({
    stdin: { contents: source, resolveDir: src, loader: "ts" },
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
const post = async (mf, path, body, headers = {}, ms = 10000) => {
  const t0 = Date.now()
  try {
    const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, headers, signal: AbortSignal.timeout(ms) })
    return { status: r.status, text: await r.text(), applied: r.headers.get("preference-applied"), at: r.headers.get("trigger-at"), took: Date.now() - t0 }
  } catch (e) { if (e?.name === "TimeoutError") return { timedOut: true }; throw e }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const BAD = '{"error":"Trigger-At is not an RFC 3339 date-time (2026-12-24T09:00:00Z)"}'
const call = (method, argument) => JSON.stringify({ actor: "tallytaf", key: "arg:", method, ...(argument === undefined ? {} : { argument }) })
const saved = console.error
try {
  console.error = () => {}
  await check("TAF-CF1 a /fn/ request with a bad Trigger-At while the functions Layer is still building: 400 at once, not 503 after 30 s", async () => {
    const mf = await worker("never")
    try {
      // (its bound derived from what it claims, ticket 326: a refusal that does not wait on the functions Layer takes as
      // long as a request in the same run that needs no Layer. Each is allowed the slowest of the controls sent before
      // it, POST /call refused for the same header, plus their spread; one that waited on the Layer takes the Layer's
      // wait, 30 s (FUNCTIONS_WAIT), and is cut off at the bound. The first control pays the Worker's start, so the
      // bound holds it too; no constant stands for it)
      const controls = []
      const control = async () => {
        const c = await post(mf, "/call", "not json", { "trigger-at": "soon" }, 60_000)
        assert.ok(c.status === 400 && c.text === BAD, `the control: POST /call with a bad Trigger-At, which needs no Layer: ${JSON.stringify(c)}`)
        controls.push(c.took)
      }
      await control()
      // (with Prefer, and with no Prefer: the header alone is checked first)
      for (const headers of [{ "trigger-at": "soon", prefer: "respond-async" }, { "trigger-at": "1" }]) {
        await control()
        const slowest = Math.max(...controls), bound = slowest + (slowest - Math.min(...controls))
        const said = `${bound} ms, the slowest of ${controls.length} controls that need no Layer (${controls.join(", ")} ms) plus their spread: it waited on the functions Layer`
        const got = await post(mf, "/fn/usetaf", "1", headers, bound)
        assert.ok(got.timedOut !== true, `${JSON.stringify(headers)}: not answered within ${said}`)
        assert.equal(got.status, 400, JSON.stringify(got))
        assert.equal(got.text, BAD)
        assert.ok(got.took <= bound, `${JSON.stringify(headers)}: answered after ${got.took} ms, past ${said}`)
        console.log(`# TAF-CF1 ${JSON.stringify(headers)}: answered in ${got.took} ms, within ${bound} ms (controls ${controls.join(", ")} ms)`)
      }
    } finally { await mf.dispose() }
  })
  await check("TAF-CF2 a /fn/ request with a bad Trigger-At whose functions Layer failed to build: 400, not 500", async () => {
    const mf = await worker("later")
    try {
      const control = await post(mf, "/fn/usetaf", "1")
      assert.equal(control.status, 500, `the control: ${JSON.stringify(control)}`)
      const got = await post(mf, "/fn/usetaf", "1", { "trigger-at": "soon" })
      assert.equal(got.status, 400, JSON.stringify(got))
      assert.equal(got.text, BAD)
    } finally { await mf.dispose() }
  })
  await check("TAF-CF3 POST /call with a bad Trigger-At: 400 before its body or method is read (a body that is not JSON, a method that does not exist)", async () => {
    const mf = await worker("good")
    try {
      for (const body of [call("bump", "x"), "not json", call("nosuch")]) {
        const got = await post(mf, "/call", body, { "trigger-at": "2026-13-01T00:00:00Z" })
        assert.equal(got.status, 400, `${body}: ${JSON.stringify(got)}`)
        assert.equal(got.text, BAD)
      }
      assert.deepEqual((await post(mf, "/call", call("seen"))).text, '{"_tag":"Success","value":[]}\n', "a refused call ran")
      // (every other POST too: an actor method's route, creation, a receipt, an unknown path)
      for (const path of ["/tallytaf/arg%3A/bump", "/tallytaf", "/tallytaf/arg%3A/bump/receipts", "/nosuch/a/b/c/d/e"]) {
        const got = await post(mf, path, '"x"', { "trigger-at": "soon" })
        assert.equal(got.status, 400, `${path}: ${JSON.stringify(got)}`)
      }
    } finally { await mf.dispose() }
  })
  await check("TAF-CF4 POST /call with a good Trigger-At keeps the call for its time, as an actor method's route does: 202 with Preference-Applied and the time echoed, run then, once", async () => {
    const mf = await worker("good")
    try {
      const at = new Date(Date.now() + 1500)
      const got = await post(mf, "/call", call("bump", "later"), { "trigger-at": at.toISOString(), "idempotency-key": "k-taf4" })
      // (its body the timer's reference, ticket 71)
      const ref = JSON.parse(got.text)
      assert.deepEqual([got.status, ref, got.applied, got.at], [202, { actor: { actor: "tallytaf", key: "arg:" }, method: "bump", timer: ref.timer }, "respond-async", at.toISOString()], JSON.stringify(got))
      assert.equal((await post(mf, "/call", call("seen"))).text, '{"_tag":"Success","value":[]}\n', "run before its time")
      await sleep(2500)
      assert.equal((await post(mf, "/call", call("seen"))).text, '{"_tag":"Success","value":["later"]}\n', "not run at its time")
    } finally { await mf.dispose() }
  })
  await check("TAF-CF5 POST /call: Prefer: respond-async alone triggers the call now (202 with Preference-Applied, no Trigger-At); a good Trigger-At on a method that streams is 400; on a submission it is ignored", async () => {
    const mf = await worker("good")
    try {
      const got = await post(mf, "/call", call("bump", "now"), { prefer: "respond-async" })
      assert.deepEqual([got.status, got.text, got.applied, got.at], [202, "null", "respond-async", null], JSON.stringify(got))
      await sleep(300)
      assert.equal((await post(mf, "/call", call("seen"))).text, '{"_tag":"Success","value":["now"]}\n')
      const streams = await post(mf, "/call", call("ticks"), { "trigger-at": new Date(Date.now() + 60000).toISOString() })
      assert.equal(streams.status, 400, JSON.stringify(streams))
      assert.equal(streams.text, '{"error":"ticks streams or receives, so it cannot be triggered"}')
      const submitted = await post(mf, "/tallytaf/arg%3A/bump/receipts", '"kept"', { "trigger-at": new Date(Date.now() + 60000).toISOString() })
      assert.equal(submitted.status, 202, JSON.stringify(submitted))
      assert.match(submitted.text, /"handle":"rcpt-/)
    } finally { await mf.dispose() }
  })
} finally { console.error = saved; rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
