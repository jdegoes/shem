// Adversarial regressions for the Cloudflare provider, pass 86, on Miniflare
// (as test/adversarial85.mjs). Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "miniflare"

const source = `
import { Schema } from "effect"
import { Actor, Child, Timer } from "shem"
import { serve } from "./shem-cloudflare.js"
// ADV86-CF1: decision 268 sets an alarm's next alarm only after its sends, so a run cut off mid-send is retried by the
// runtime. But a wire the alarm delivers meanwhile (here, to the object itself: the first moved sleep's end) may set a
// timer, and \`schedule\` sets the alarm for it (\`getAlarm()\` is null while an alarm runs): that alarm, set while one
// runs, replaces the runtime's retry as decision 268's did. Here the first of 2000 tied 1.5 s sleeps to end starts a
// 40 s sleep; the object is cut off while its alarm delivers the ties, and after a restart the tally stays where it
// was until the 40 s sleep ends.
const Tally = Actor.define("tally86", { methods: { bump: {}, count: { result: Schema.Number } } })
const tally = Actor.implement(Tally)({ state: Schema.Number, init: () => 0, methods: { bump: ({ state }) => ({ state: state + 1 }), count: ({ state, succeed }) => [succeed(state)] } })
const Many = Actor.define("many86", { methods: { go: { argument: { n: Schema.Number, t: Schema.Number, late: Schema.Number }, result: Schema.Number } } })
const many = Actor.implement(Many)({
  methods: {
    go: Child.invocation(Many.methods.go, {
      state: Schema.Struct({ n: Schema.Number, t: Schema.Number, late: Schema.Number, done: Schema.Number }),
      init: ({ n, t, late }) => ({ n, t, late, done: 0 }),
      children: { ties: Child.many(Timer.Sleep), late: Child.one(Timer.Sleep) },
      on: {
        start: ({ state, call }) => Array.from({ length: state.n }, (_, i) => call("ties", { millis: state.t }, { key: String(i) })),
        done: {
          late: ({ state, succeed }) => [succeed(state.done)],
          // (the first tie to end sets a later sleep: set while the alarm still sends the other ties)
          ties: ({ state, client, call }) => ({ state: { ...state, done: state.done + 1 }, do: [client(Actor.upsert(Tally)()).bump().forget(), ...(state.done === 0 ? [call("late", { millis: state.late })] : [])] })
        }
      }
    })
  }
})
const { ShemActor, worker } = serve({ actors: [many, tally] })
export { ShemActor }
export default worker
`
const out = join(mkdtempSync(join(tmpdir(), "shem-cf-adv86-")), "worker.mjs")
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
const post = async (mf, path, body, ms = 5000) => {
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), ms)
  try {
    const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: ac.signal })
    return `${r.status} ${await r.text()}`
  } catch (e) { return "waiting" } finally { clearTimeout(t) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

await check("ADV86-CF1 an alarm cut off mid-send, a wire it delivered having set a later timer, still sends its moved timers when run again", async () => {
  const key = encodeURIComponent("upsert:")
  const N = 2000
  // (cut off while the alarm delivers the 1.5 s sleeps; the 40 s sleep, set by the first to end, is ahead)
  for (const cut of [3000, 4000]) {
    const dir = mkdtempSync(join(tmpdir(), "shem-cf-adv86-store-"))
    const first = make(dir)
    void post(first, `/many86/${key}/go`, JSON.stringify({ n: N, t: 1500, late: 40000 }), 60000)
    await sleep(cut)
    await first.dispose()
    const second = make(dir)
    try {
      // only the tally is asked (asking many86 would wake it by a wire): its alarm alone must finish the sends
      let seen = ""
      for (let i = 0; i < 10 && seen !== `200 ${N}`; i++) { await sleep(1000); seen = await post(second, `/tally86/${key}/count`) }
      assert.equal(seen, `200 ${N}`, `cut off at ${cut} ms: 10 s after the restart the tally is at ${seen}: the 1.5 s sleeps wait for the 40 s one`)
    } finally { await second.dispose() }
  }
})
process.exit(failed ? 1 : 0)
