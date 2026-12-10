// Adversarial regressions for the Cloudflare provider, pass 80, on Miniflare
// (as test/adversarial79.mjs). Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "miniflare"

const source = `
import { Effect, Layer, Schema, Exit } from "effect"
import { Actor, Fn, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
// ADV80-CF1: a numbered wire the object already applied (a restored sender's outbox sends it again) is dropped
// before the object is loaded (shem-cloudflare.ts deliver: the \`from:\` check returns [] ahead of \`load\`), so a
// restored object woken only by such a wire neither sends its own stored outbox nor re-runs its function calls:
// the README says an evicted object sends its stored outbox when a wire next wakes it. Here the bumper's request to
// the tally waits in its outbox behind a function call whose Layer takes 1.5 s to build; the object is evicted;
// the only wire that then reaches it is one it had applied already, and the request never goes.
const Warm = Fn.define("warm80cf", { argument: Schema.Number, result: Schema.Number })
const warm = Layer.unwrap(Effect.as(Effect.sleep("1500 millis"), Fn.implement(Warm)((n) => Effect.succeed(n))))
const Tally = Actor.define("tally80cf", { methods: { bump: { result: Schema.Number }, count: { result: Schema.Number } } })
const tally = Actor.implement(Tally)({
  state: Schema.Number, on: { start: () => ({ state: 0 }) },
  methods: { bump: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }), count: ({ state, succeed }) => [succeed(state)] }
})
const Bumper = Actor.define("bumper80cf", { methods: { go: { result: Schema.Number }, peek: { result: Schema.Number } } })
const bumper = Actor.implement(Bumper)({
  methods: {
    go: Method.implement(Bumper.methods.go)({
      calls: { f: Call.one(Warm), b: Call.one(Tally.methods.bump) },
      on: { start: ({ request }) => [request.f(1), request.b(undefined, Actor.idFor(Tally)())], response: { f: () => [], b: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] } }
    }),
    peek: ({ succeed }) => [succeed(0)]
  }
})
const { ShemActor, worker } = host({ actors: [tally, bumper], functions: warm })
export { ShemActor }
export default worker
`
const out = join(mkdtempSync(join(tmpdir(), "shem-cf-adv80-")), "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const make = (persist) => new Miniflare({
  modules: true, scriptPath: out, modulesRoot: join(out, ".."), compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }, durableObjectsPersist: persist
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const post = async (mf, path, ms = 5000) => {
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), ms)
  try {
    const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", signal: ac.signal })
    return `${r.status} ${await r.text()}`
  } catch (e) { return "waiting" } finally { clearTimeout(t) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

await check("ADV80-CF1 a restored object woken only by a numbered wire it already applied sends its stored outbox", async () => {
  const dir = mkdtempSync(join(tmpdir(), "shem-cf-adv80-store-"))
  const key = encodeURIComponent("arg:")
  const name = "bumper80cf/arg:"
  // a numbered wire from the tally's outbox (a one-turn peek, answered to no one), as a restored tally sends it again
  const numbered = async (mf, seq) => {
    const ns = await mf.getDurableObjectNamespace("SHEM")
    return ns.get(ns.idFromName(name)).fetch("https://shem/deliver", { method: "POST",
      body: JSON.stringify({ name, from: "tally80cf/arg:", seq, wire: { t: "invoke", handle: "h-peek", method: "peek", argument: null, key: "h-peek", replyTo: { kind: "void" } } }) }).then((r) => r.text())
  }
  const first = make(dir)
  await post(first, `/bumper80cf/${key}/peek`)
  await numbered(first, 1)                       // applied: the bumper's mark for the tally is 1
  void post(first, `/bumper80cf/${key}/go`, 1500) // its bump waits in the outbox behind the function call
  await sleep(700)
  await first.dispose()                           // evicted, the bump stored and not sent
  const second = make(dir)
  try {
    await numbered(second, 1)                     // the same wire again: the only one that wakes the bumper
    await sleep(3000)
    assert.equal(await post(second, `/tally80cf/${key}/count`), "200 1", "the bumper's stored outbox was not sent when a wire woke it")
  } finally { await second.dispose() }
})
process.exit(failed ? 1 : 0)
