// Adversarial regressions for the Cloudflare provider, pass 84, on Miniflare
// (as test/adversarial83.mjs). Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"
// (requests over connections kept open: Miniflare's dispatchFetch closes each, and its polls used up the ports)
import { send } from "./send.mjs"
import { settle, until } from "./store-peek.mjs"

const source = `
import { Schema } from "effect"
import { Actor, Timer, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
import { peekable, withStorePeek } from "../test/store-peek-worker.mjs"
// ADV84-CF1: an alarm moves its due timers into the numbered outbox and deletes them in one write, then sends them
// (decision 266). Cut off while sending (evicted, killed), the alarm is run again by the runtime, as an alarm that did
// not complete is; but that run finds no timer due and returns before it looks at the outbox
// (shem-cloudflare.ts \`alarm\`: \`if (dueKeys.length === 0) return []\` comes before the "freshly woken object" branch),
// so the stored sends wait until some other wire wakes the object: an actor driven by its timers alone stalls.
// Here 2000 sleeps of one time each bump another actor (tally84) as they end; the object is cut off while its alarm
// is delivering them; after a restart nothing but the alarm runs the object, and the tally stays where it was.
// (The cut is made by what many84 has stored, \`/store-peek\`: its timers moved to its outbox, the sleeps' ends it sends
// itself, and some of those sent, some not. Made by the tally's count instead, it fell after the sends: the bumps go
// out after the alarm's own deliveries, and the tally moved only once they were all made, so the check passed against
// the bug restored.)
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
// (go started by another actor's trigger: no caller over a request waits on it, so none is gone when the runtime is
// cut off and none fences it; started by the test's call, the call's lease ran out, 10 s, on a loaded machine before
// the restart had sent all, and the call was let go with the tally short; triggered by the test, its kept trigger was
// delivered again after the restart, a wire that woke many84)
const Start = Actor.define("start84", { methods: { kick: { argument: { n: Schema.Number, t: Schema.Number } } } })
const start = Actor.implement(Start)({ calls: { go: Call.one(Many.methods.go) }, methods: { kick: ({ argument, trigger }) => [trigger.go(argument, Actor.idFor(Many)())] } })
const hosted = host({ actors: [many, tally, start] })
// (what an object has stored, read without waking its actor: test/store-peek-worker.mjs)
export const ShemActor = peekable(hosted.ShemActor)
export default withStorePeek(hosted.worker)
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv84-")), "worker.mjs")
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

await check("ADV84-CF1 an alarm run again after being cut off mid-send sends the outbox its first run stored", async () => {
  const key = encodeURIComponent("arg:")
  const N = 2000
  // (cut off while the alarm delivers them: once it has made the first, and a quarter; watched, not at fixed times,
  // which a loaded machine reached before the turn setting the 2000 timers was even stored)
  for (const made of [1, N / 4]) {
    const dir = tempDir(join(tmpdir(), "shem-cf-adv84-store-"))
    const first = make(dir)
    assert.equal(await post(first, `/start84/${key}/kick`, JSON.stringify({ n: N, t: 1500 }), 60000), "200 null")
    // (the kick's trigger gone from start84's outbox, so nothing but many84's alarm sends many84 anything after the cut)
    await until(first, "start84/arg:", (s) => !s.keys.out, "start84's trigger sent")
    // (many84 watched by long poll, answered as what it stored changes: cut once its alarm has moved the timers to its
    // outbox and made \`made\` of the sends)
    const stored = await until(first, "many84/arg:", (s) => !s.keys.timer && (s.outbox.many84 ?? 0) > 0 && s.outbox.many84 <= N - made, "the alarm sending")
    const cut = `once many84 stored ${JSON.stringify(stored.outbox)}`
    await first.dispose()
    const second = make(dir)
    try {
      // only the tally is asked (asking many84 would wake it by a wire): its alarm alone must finish the sends
      // (until it has all N, or it stalls: neither the tally nor what many84 has stored changes over 10 looks in a
      // row, 10 s, as the 10 s it was given. While the alarm goes on sending, however slowly on a loaded machine, it is
      // not stalled: the bumps go out after its own deliveries, so the tally stays where it was until they are made,
      // and on a machine running 16 of these that took longer than 10 s)
      const count = async () => { const value = await read(second, `/tally84/${key}/count`); return { value, done: value === `200 ${N}` } }
      const stalled = await settle(second, ["many84/arg:"], count)
      // a wire to many84 sends what it stored (shown for the report)
      await read(second, `/many84/${key}/ping`)
      const after = await settle(second, ["many84/arg:"], count)
      assert.equal(stalled, `200 ${N}`, `cut off ${cut}: after the restart the tally stayed at ${stalled} until a wire woke many84 (then ${after})`)
    } finally { await second.dispose() }
  }
})
process.exit(failed ? 1 : 0)
