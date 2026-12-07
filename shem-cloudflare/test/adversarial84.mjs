// Adversarial regressions for the Cloudflare provider, pass 84, on Miniflare
// (as test/adversarial83.mjs). Each check prints `ok - <name>` or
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
// ADV84-CF1: an alarm moves its due timers into the numbered outbox and deletes them in one write, then sends them
// (decision 266). Cut off while sending (evicted, killed), the alarm is run again by the runtime, as an alarm that did
// not complete is; but that run finds no timer due and returns before it looks at the outbox
// (shem-cloudflare.ts \`alarm\`: \`if (dueKeys.length === 0) return []\` comes before the "freshly woken object" branch),
// so the stored sends wait until some other wire wakes the object: an actor driven by its timers alone stalls.
// Here 2000 sleeps of one time each bump another actor (tally84) as they end; the object is cut off while its alarm
// is delivering them; after a restart nothing but the alarm runs the object, and the tally stays where it was.
const Tally = Actor.define("tally84", { methods: { bump: {}, count: { result: Schema.Number } } })
const tally = Actor.implement(Tally)({ state: Schema.Number, init: () => 0, methods: { bump: ({ state }) => ({ state: state + 1 }), count: ({ state, succeed }) => [succeed(state)] } })
const Many = Actor.define("many84", { methods: { ping: { result: Schema.Number }, go: { argument: { n: Schema.Number, t: Schema.Number }, result: Schema.Number } } })
const many = Actor.implement(Many)({
  methods: {
    ping: ({ succeed }) => [succeed(1)],
    go: Child.invocation(Many.methods.go, {
      state: Schema.Struct({ n: Schema.Number, t: Schema.Number, done: Schema.Number }),
      init: ({ n, t }) => ({ n, t, done: 0 }),
      children: { ties: Child.many(Timer.Sleep) },
      on: {
        start: ({ state, call }) => Array.from({ length: state.n }, (_, i) => call("ties", { millis: state.t }, { key: String(i) })),
        done: { ties: ({ state, client, succeed }) => ({ state: { ...state, done: state.done + 1 }, do: [client(Actor.upsert(Tally)()).bump().forget(), ...(state.done + 1 === state.n ? [succeed(state.n)] : [])] }) }
      }
    })
  }
})
const { ShemActor, worker } = serve({ actors: [many, tally] })
export { ShemActor }
export default worker
`
const out = join(mkdtempSync(join(tmpdir(), "shem-cf-adv84-")), "worker.mjs")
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

await check("ADV84-CF1 an alarm run again after being cut off mid-send sends the outbox its first run stored", async () => {
  const key = encodeURIComponent("upsert:")
  const N = 2000
  // (cut off at two times after the sleeps' end, while the alarm delivers them)
  for (const cut of [1800, 2000]) {
    const dir = mkdtempSync(join(tmpdir(), "shem-cf-adv84-store-"))
    const first = make(dir)
    void post(first, `/many84/${key}/go`, JSON.stringify({ n: N, t: 1500 }), 60000)
    await sleep(cut)
    await first.dispose()
    const second = make(dir)
    try {
      // only the tally is asked (asking many84 would wake it by a wire): its alarm alone must finish the sends
      let seen = ""
      for (let i = 0; i < 10 && seen !== `200 ${N}`; i++) { await sleep(1000); seen = await post(second, `/tally84/${key}/count`) }
      const stalled = seen
      // a wire to many84 sends what it stored (shown for the report)
      await post(second, `/many84/${key}/ping`)
      let after = ""
      for (let i = 0; i < 5 && after !== `200 ${N}`; i++) { await sleep(1000); after = await post(second, `/tally84/${key}/count`) }
      assert.equal(stalled, `200 ${N}`, `cut off at ${cut} ms: after the restart the tally stayed at ${stalled} until a wire woke many84 (then ${after})`)
    } finally { await second.dispose() }
  }
})
process.exit(failed ? 1 : 0)
