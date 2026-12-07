// Adversarial checks for the Cloudflare provider, pass 118, on Miniflare (as test/adversarial113.mjs). Each prints
// `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "miniflare"

// ADV118-CF1 (a check, no finding): Cloudflare has no `cancel`, so an interrupted sleep's stored timer stays until
// due. Firing then, it must be harmless (G2, G5, G7): the same slot's next sleep, started after the interrupt, ends
// at its own time, not at the stale timer's; the invocation ends once; the actor goes on answering.
const source = `
import { Effect, Schema } from "effect"
import { Actor, Child, Timer } from "shem"
import { serve } from "./shem-cloudflare.js"
const S = Actor.define("sleeper118cf", { methods: { go: { result: Schema.Array(Schema.String) }, poke: { result: Schema.Number } } })
const sleeper = Actor.implement(S)({
  state: Schema.Number, init: () => 0,
  methods: {
    go: Child.invocation(S.methods.go, {
      state: Schema.Array(Schema.String), init: () => [],
      children: { t: Child.one(Timer.Sleep), u: Child.one(Timer.Sleep) },
      on: {
        start: ({ call }) => [call("t", { millis: 1200 }), call("u", { millis: 100 })],
        done: {
          u: ({ state, children, interrupt, call }) => ({ state: [...state, "u"], do: [...(children.t ? [interrupt(children.t)] : []), call("t", { millis: 2500 })] }),
          t: ({ state, succeed }) => [succeed([...state, "t"])]
        }
      }
    }),
    poke: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] })
  }
})
const served = serve({ actors: [sleeper] })
export class ShemActor extends served.ShemActor {}
export default { fetch: (request, env) => served.worker.fetch(request, env) }
`
const dir = mkdtempSync(join(tmpdir(), "shem-cf-adv118-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
const post = async (path, body, ms = 15000) => {
  try {
    const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) })
    return `${r.status} ${(await r.text()).slice(0, 200)}`
  } catch (e) { return `no answer in ${ms / 1000} s` }
}
const saved = console.error
try {
  console.error = () => {}
  await check("ADV118-CF1 an interrupted sleep's stored timer, firing later, does not end the slot's next sleep, nor the invocation twice", async () => {
    const key = encodeURIComponent(`upsert:`)
    const t0 = Date.now()
    const got = await post(`/sleeper118cf/${key}/go`, "")
    const took = Date.now() - t0
    assert.equal(got, `200 ["u","t"]`, `the invocation's answer: ${got}`)
    assert.ok(took >= 2500, `the second sleep ended after ${took} ms: the interrupted one's timer (1200 ms) ended it`)
    // (the stale timer has fired by now; the actor answers, and a second invocation behaves the same)
    assert.equal(await post(`/sleeper118cf/${key}/poke`, ""), "200 1")
    const t1 = Date.now()
    const again = await post(`/sleeper118cf/${key}/go`, "")
    assert.equal(again, `200 ["u","t"]`, `the second invocation's answer: ${again}`)
    assert.ok(Date.now() - t1 >= 2500, `the second invocation's second sleep ended after ${Date.now() - t1} ms`)
  })
} finally {
  console.error = saved
  await mf.dispose()
  rmSync(dir, { recursive: true, force: true })
}
process.exit(failed ? 1 : 0)
