// Adversarial regressions for the Cloudflare provider, pass 86, on Miniflare
// (as test/adversarial85.mjs). Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
//
// Handshakes, not fixed waits, so the check holds under any load: the object is cut off once its alarm is mid-send
// (it stalls a write of the alarm's sends and says so, `/stalled`), and after the restart the check asks only whether
// every moved timer has fired before the later timer is due, the order decision 268 keeps. (It slept 3 s, then gave
// the restarted object 10 s: under load the start, or the restarted alarm's 2,000 sends, which the tally hears only
// once all are sent, took longer, and it failed with nothing wrong.)
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"
// (requests over connections kept open: Miniflare's dispatchFetch closes each, and its polls used up the ports)
import { send } from "./send.mjs"

const source = `
import { Schema } from "effect"
import { Actor, Timer, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
// ADV86-CF1: decision 268 sets an alarm's next alarm only after its sends, so a run cut off mid-send is retried by the
// runtime. But a wire the alarm delivers meanwhile (here, to the object itself: the first moved sleep's end) may set a
// timer, and \`schedule\` sets the alarm for it (\`getAlarm()\` is null while an alarm runs): that alarm, set while one
// runs, replaces the runtime's retry as decision 268's did. Here the first of the tied 1.5 s sleeps to end starts a
// 40 s sleep; the object is cut off while its alarm delivers the ties, and after a restart the tally stays where it
// was until the 40 s sleep ends.
const Tally = Actor.define("tally86", { methods: { bump: {}, count: { result: Schema.Number } } })
const tally = Actor.implement(Tally)({ state: Schema.Number, on: { start: () => ({ state: 0 }) }, methods: { bump: ({ state }) => ({ state: state + 1 }), count: ({ state, succeed }) => [succeed(state)] } })
const Many = Actor.define("many86", { methods: { go: { argument: { n: Schema.Number, t: Schema.Number, late: Schema.Number }, result: Schema.Number } } })
const many = Actor.implement(Many)({
  methods: {
    go: Method.implement(Many.methods.go)({
      state: Schema.Struct({ n: Schema.Number, t: Schema.Number, late: Schema.Number, done: Schema.Number }),
      calls: { ties: Call.many(Timer.Sleep), late: Call.one(Timer.Sleep), bump: Call.one(Tally.methods.bump) },
      on: {
        start: ({ argument: { n, t, late }, request }) => ({ state: { n, t, late, done: 0 }, do: Array.from({ length: n }, (_, i) => request.ties({ millis: t }, { key: String(i) })) }),
        response: {
          late: ({ state, succeed }) => [succeed(state.done)],
          // (the first tie to end sets a later sleep: set while the alarm still sends the other ties)
          ties: ({ state, request, trigger }) => ({ state: { ...state, done: state.done + 1 }, do: [trigger.bump(undefined, Actor.idFor(Tally)()), ...(state.done === 0 ? [request.late({ millis: state.late })] : [])] })
        }
      }
    })
  }
})
// (go started by another actor's trigger: no caller over a request waits on it, so none is gone when the runtime is
// cut off and none fences it; started by the test's call, the call's lease ran out, 10 s after the cut, on a loaded
// machine before the restart had done all, and the call was let go short)
const Start = Actor.define("start86", { methods: { kick: { argument: { n: Schema.Number, t: Schema.Number, late: Schema.Number } } } })
const start = Actor.implement(Start)({ calls: { go: Call.one(Many.methods.go) }, methods: { kick: ({ argument, trigger }) => [trigger.go(argument, Actor.idFor(Many)())] } })
const hosted = host({ actors: [many, tally, start] })
// (while \`stallAt\` is set, an alarm's \`stallAt\`-th snapshot write never completes, and \`stalled\` says so: the alarm
// is then mid-send, its first ties delivered, the rest not, and the test cuts the object off)
const stall = (globalThis.__stall86 ??= { stallAt: 0, writes: 0, stalled: false })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) {
    const self = { alarming: false }
    const storage = new Proxy(state.storage, { get: (t, k) => {
      const v = Reflect.get(t, k, t)
      if (typeof v !== "function") return v
      if (k === "put") return (a, ...r) => {
        if (self.alarming && stall.stallAt > 0 && typeof a === "object" && a !== null && "hostParts" in a && ++stall.writes >= stall.stallAt) {
          stall.stalled = true
          return new Promise(() => {})
        }
        return v.call(t, a, ...r)
      }
      return v.bind(t)
    } })
    super(new Proxy(state, { get: (t, k) => k === "storage" ? storage : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env)
    this.self = self
  }
  async alarm() { this.self.alarming = true; try { return await super.alarm() } finally { this.self.alarming = false } }
}
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname === "/stall") { stall.stallAt = Number(url.searchParams.get("at")); return new Response("set") }
    if (url.pathname === "/stalled") return new Response(String(stall.stalled))
    return hosted.worker.fetch(request, env, ctx)
  }
}
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv86-")), "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: process.env.SHEM_CF_SRC ?? new URL("../src", import.meta.url).pathname, loader: "ts" },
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
// (`post`: a write, unkeyed, never sent again; `read`: a Shem method that only reads, sent with a key of its own,
// so `send` sends it again when workerd closed its kept-open connection unread, ticket 624)
const post = async (mf, path, body, ms = 5000, headers = {}) => {
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), ms)
  try {
    const r = await send(mf, `http://shem${path}`, { method: "POST", /* write */ headers, body, signal: ac.signal })
    return `${r.status} ${await r.text()}`
  } catch (e) { return "waiting" } finally { clearTimeout(t) }
}
let reads = 0
const read = (mf, path) => post(mf, path, "", 5000, { "idempotency-key": `read-${process.pid}-${++reads}` })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

await check("ADV86-CF1 an alarm cut off mid-send, a wire it delivered having set a later timer, still sends its moved timers when run again", async () => {
  const key = encodeURIComponent("arg:")
  const N = 200, TIE = 1500, LATE = 40000
  // (cut off as the alarm delivers the ties: after its 2nd write, the first tie's (which set the 40 s sleep), and
  // after its 100th; the 40 s sleep is ahead)
  for (const at of [2, 100]) {
    const dir = tempDir(join(tmpdir(), "shem-cf-adv86-store-"))
    const first = make(dir)
    assert.equal(await post(first, `/stall?at=${at}`, ""), "200 set")
    const started = Date.now()
    assert.equal(await post(first, `/start86/${key}/kick`, JSON.stringify({ n: N, t: TIE, late: LATE }), 60000), "200 null")
    // (the handshake: the alarm is mid-send; bounded by the later timer, before which it must be)
    while ((await send(first, "http://shem/stalled", { signal: AbortSignal.timeout(5000) }).then(async (r) => `${r.status} ${await r.text()}`, () => "waiting")) !== "200 true") {
      assert.ok(Date.now() < started + TIE + LATE, `cut at write ${at}: the alarm never reached its ${at}th write`)
      await sleep(20)
    }
    await first.dispose()
    // (the 40 s sleep is set as the first tie ends, no earlier than this; every tie must fire before it is due)
    const lateDue = started + TIE + LATE
    const second = make(dir)
    try {
      // only the tally is asked (asking many86 would wake it by a wire): its alarm alone must finish the sends
      let seen = ""
      while (seen !== `200 ${N}` && Date.now() < lateDue) { await sleep(100); seen = await read(second, `/tally86/${key}/count`) }
      assert.equal(seen, `200 ${N}`, `cut at write ${at}: when the 40 s sleep fell due the tally was at ${seen}: the 1.5 s sleeps waited for the 40 s one`)
    } finally { await second.dispose() }
  }
})
process.exit(failed ? 1 : 0)
