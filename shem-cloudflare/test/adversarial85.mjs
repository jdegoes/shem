// Adversarial regressions for the Cloudflare provider, pass 85, on Miniflare
// (as test/adversarial84.mjs). Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"
// (requests over connections kept open, test/send.mjs; what an object has stored, by long poll, test/store-peek.mjs)
import { send } from "./send.mjs"
import { settle, until } from "./store-peek.mjs"

const source = `
import { Schema } from "effect"
import { Actor, Timer, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
import { peekable, withStorePeek } from "../test/store-peek-worker.mjs"
// ADV85-CF1: decision 267 has an alarm cut off mid-send (evicted, killed) send its stored outbox when the runtime
// runs it again. But before it writes and sends anything, the alarm sets the object's alarm for the next timer still
// ahead (shem-cloudflare.ts \`alarm\`: \`if (next !== undefined) await this.state.storage.setAlarm(...)\`, inside the
// lock, before the timers move to the outbox). An alarm set while one runs replaces the runtime's retry of the run
// that was cut off, so the due timers it had moved wait until that later timer is due: here 2000 sleeps of 1.5 s end
// beside one of 600 s; the object is cut off while its alarm delivers them, and after a restart the tally stays where
// it was until the 600 s sleep ends (without the later sleep, test/adversarial84.mjs, it reaches 2000 at once).
// (pass 114: the tally was given 10 s, beside a 40 s sleep; under load, six runs at once, delivering the 2000 bumps
// after the restart took 14-15 s, all of them arriving, so the check failed for the test's budget, not for Shem. The
// later sleep is now 600 s and the tally is given 60 s: still far apart, so the old bug still fails it.)
// (audit 6: the cut is made by what many85 has stored, its sleeps' ends moved to its outbox and some sent, not at
// 2.5 s and 3 s; and the tally waits while anything moves, failing once nothing has for 10 s, not for a fixed 60 s)
const Tally = Actor.define("tally85", { methods: { bump: {}, count: { result: Schema.Number } } })
const tally = Actor.implement(Tally)({ state: Schema.Number, on: { start: () => ({ state: 0 }) }, methods: { bump: ({ state }) => ({ state: state + 1 }), count: ({ state, succeed }) => [succeed(state)] } })
const Many = Actor.define("many85", { methods: { go: { argument: { n: Schema.Number, t: Schema.Number, late: Schema.Number }, result: Schema.Number } } })
const many = Actor.implement(Many)({
  methods: {
    go: Method.implement(Many.methods.go)({
      state: Schema.Struct({ n: Schema.Number, t: Schema.Number, late: Schema.Number, done: Schema.Number }),
      calls: { ties: Call.many(Timer.Sleep), late: Call.one(Timer.Sleep), bump: Call.one(Tally.methods.bump) },
      on: {
        start: ({ argument: { n, t, late }, request }) => ({ state: { n, t, late, done: 0 }, do: [request.late({ millis: late }), ...Array.from({ length: n }, (_, i) => request.ties({ millis: t }, { key: String(i) }))] }),
        response: {
          late: ({ state, succeed }) => [succeed(state.done)],
          ties: ({ state, request, trigger }) => ({ state: { ...state, done: state.done + 1 }, do: [trigger.bump(undefined, Actor.idFor(Tally)())] })
        }
      }
    })
  }
})
// (go started by another actor's trigger: no caller over a request waits on it, so none is gone when the runtime is
// cut off and none fences it; started by the test's call, the call's lease ran out, 10 s after the cut, on a loaded
// machine before the restart had done all, and the call was let go short)
const Start = Actor.define("start85", { methods: { kick: { argument: { n: Schema.Number, t: Schema.Number, late: Schema.Number } } } })
const start = Actor.implement(Start)({ calls: { go: Call.one(Many.methods.go) }, methods: { kick: ({ argument, trigger }) => [trigger.go(argument, Actor.idFor(Many)())] } })
const hosted = host({ actors: [many, tally, start] })
// (what an object has stored, read without waking its actor: test/store-peek-worker.mjs)
export const ShemActor = peekable(hosted.ShemActor)
export default withStorePeek(hosted.worker)
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv85-")), "worker.mjs")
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

await check("ADV85-CF1 an alarm cut off mid-send, with a later timer pending, still sends its moved timers when run again", async () => {
  const key = encodeURIComponent("arg:")
  const N = 2000
  // (cut off while the alarm delivers the 1.5 s sleeps, once it has made the first, and a quarter; the 600 s sleep is
  // still ahead)
  for (const made of [1, N / 4]) {
    const dir = tempDir(join(tmpdir(), "shem-cf-adv85-store-"))
    const first = make(dir)
    assert.equal(await post(first, `/start85/${key}/kick`, JSON.stringify({ n: N, t: 1500, late: 600000 }), 60000), "200 null")
    // (the kick's trigger gone from start85's outbox, so nothing but many85's alarm sends many85 anything after the cut)
    await until(first, "start85/arg:", (s) => !s.keys.out, "start85's trigger sent")
    const stored = await until(first, "many85/arg:", (s) => (s.outbox.many85 ?? 0) > 0 && s.outbox.many85 <= N - made, "the alarm sending")
    const cut = `once many85 stored ${JSON.stringify(stored.outbox)}`
    await first.dispose()
    const second = make(dir)
    try {
      // only the tally is asked (asking many85 would wake it by a wire): its alarm alone must finish the sends (until
      // the tally has all N, or neither it nor what many85 has stored changes for 10 s)
      const count = async () => { const value = await read(second, `/tally85/${key}/count`); return { value, done: value === `200 ${N}` } }
      const seen = await settle(second, ["many85/arg:"], count)
      assert.equal(seen, `200 ${N}`, `cut off ${cut}: after the restart the tally stopped at ${seen}: the 1.5 s sleeps wait for the 600 s one`)
    } finally { await second.dispose() }
  }
})
process.exit(failed ? 1 : 0)
