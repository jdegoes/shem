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
import { Actor, Timer, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
// ADV84-CF1: an alarm moves its due timers into the numbered outbox and deletes them in one write, then sends them
// (decision 266). Cut off while sending (evicted, killed), the alarm is run again by the runtime, as an alarm that did
// not complete is; but that run finds no timer due and returns before it looks at the outbox
// (shem-cloudflare.ts \`alarm\`: \`if (dueKeys.length === 0) return []\` comes before the "freshly woken object" branch),
// so the stored sends wait until some other wire wakes the object: an actor driven by its timers alone stalls.
// Here 2000 sleeps of one time each bump another actor (tally84) as they end; the object is cut off while its alarm
// is delivering them; after a restart nothing but the alarm runs the object, and the tally stays where it was.
const Tally = Actor.define("tally84", { methods: { bump: {}, count: { result: Schema.Number } } })
const tally = Actor.implement(Tally)({ state: Schema.Number, on: { start: () => ({ state: 0 }) }, methods: { bump: ({ state }) => ({ state: state + 1 }), count: ({ state, succeed }) => [succeed(state)] } })
const Many = Actor.define("many84", { methods: { ping: { result: Schema.Number }, go: { argument: { n: Schema.Number, t: Schema.Number }, result: Schema.Number } } })
const many = Actor.implement(Many)({
  methods: {
    ping: ({ succeed }) => [succeed(1)],
    go: Method.implement(Many.methods.go)({
      state: Schema.Struct({ n: Schema.Number, t: Schema.Number, done: Schema.Number }),
      calls: { ties: Call.many(Timer.Sleep), bump: Call.one(Tally.methods.bump) },
      on: {
        start: ({ argument: { n, t }, request }) => ({ state: { n, t, done: 0 }, do: Array.from({ length: n }, (_, i) => request.ties({ millis: t }, { key: String(i) })) }),
        response: { ties: ({ state, request, succeed, trigger }) => ({ state: { ...state, done: state.done + 1 }, do: [trigger.bump(undefined, Actor.idFor(Tally)()), ...(state.done + 1 === state.n ? [succeed(state.n)] : [])] }) }
      }
    })
  }
})
const { ShemActor, worker } = host({ actors: [many, tally] })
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
  const key = encodeURIComponent("arg:")
  const N = 2000
  // (cut off while the alarm delivers them: once the tally has its first bumps, and 200 ms after; watched, not at fixed
  // times, which a loaded machine reached before the turn setting the 2000 timers was even stored)
  for (const extra of [0, 200]) {
    const dir = mkdtempSync(join(tmpdir(), "shem-cf-adv84-store-"))
    const first = make(dir)
    void post(first, `/many84/${key}/go`, JSON.stringify({ n: N, t: 1500 }), 60000)
    let started = ""
    for (let i = 0; i < 600 && (started === "" || started === "200 0" || started === "waiting"); i++) { await sleep(25); started = await post(first, `/tally84/${key}/count`) }
    await sleep(extra)
    const cut = `${extra} ms after the tally read ${started}`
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
      assert.equal(stalled, `200 ${N}`, `cut off ${cut}: after the restart the tally stayed at ${stalled} until a wire woke many84 (then ${after})`)
    } finally { await second.dispose() }
  }
})
process.exit(failed ? 1 : 0)
