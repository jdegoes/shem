// Adversarial regressions for the Cloudflare provider, pass 51, on Miniflare
// (as test/adversarial46.mjs). Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "miniflare"

const source = `
import { Schema } from "effect"
import { Actor, Timer, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
// ADV51-CF1: every pending timer of an object is kept in ONE stored value ("timers", shem-cloudflare.ts
// \`schedule\`), read and rewritten whole on each new timer, and a timer whose sleep was abandoned (a timeout
// that lost its race: the sleep's node is gone) stays in it until it is due. Each entry carries its wire and
// the actor's address (its key: an argument key holds the constructor argument, a harness's instructions, say).
// Once the list outgrows what one stored value may hold (SQLITE_TOOBIG), \`schedule\` throws (logged by the
// flush), so every later sleep of that actor is never scheduled and never ends.
const Racer = Actor.define("racer51cf", { make: { pad: Schema.String }, methods: {
  quick: { result: Schema.String },
  nap: { argument: { ms: Schema.Number }, result: Schema.String } } })
const racer = Actor.implement(Racer)({
  methods: {
    // a request raced against a long timeout: the short wait wins, the hour-long timeout is abandoned
    quick: Method.implement(Racer.methods.quick)({
      calls: { timeout: Call.one(Timer.Sleep), work: Call.one(Timer.Sleep) },
      on: {
        start: ({ request }) => [request.timeout({ millis: 3600000 }), request.work({ millis: 1 })],
        response: { timeout: ({ succeed }) => [succeed("timed out")], work: ({ succeed }) => [succeed("quick")] }
      }
    }),
    nap: Method.implement(Racer.methods.nap)({
      state: Schema.Number,
      calls: { t: Call.one(Timer.Sleep) },
      on: { start: ({ argument, request }) => { const state = (({ ms }) => ms)(argument); return { state, do: [request.t({ millis: state })] } }, response: { t: ({ succeed }) => [succeed("rested")] } }
    })
  }
})
const { ShemActor, worker } = host({ actors: [racer] })
export { ShemActor }
export default worker
`
const out = join(mkdtempSync(join(tmpdir(), "shem-cf-adv51-")), "worker.mjs")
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
const post = async (path, body) => {
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), 3000)
  try {
    const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", signal: ac.signal, ...(body === undefined ? {} : { body }) })
    return { status: r.status, text: await r.text() }
  } catch (e) { return { status: "timeout", text: String(e?.message ?? e) } } finally { clearTimeout(t) }
}

try {
  await check("ADV51-CF1 abandoned timeouts do not stop an actor's timers: a sleep still ends after many requests raced against timeouts", async () => {
    // a 30 KB constructor argument (a long system prompt, say): 80 abandoned timeouts make about 2.4 MB of timers
    const key = encodeURIComponent("arg:" + JSON.stringify({ pad: "x".repeat(30000) }))
    for (let i = 0; i < 80; i++) {
      const q = await post(`/racer51cf/${key}/quick`)
      assert.deepEqual(q, { status: 200, text: '"quick"' }, `request ${i}`)
    }
    const nap = await post(`/racer51cf/${key}/nap`, JSON.stringify({ ms: 50 }))
    assert.deepEqual(nap, { status: 200, text: '"rested"' })
  })
} finally { await mf.dispose() }
process.exit(failed ? 1 : 0)
