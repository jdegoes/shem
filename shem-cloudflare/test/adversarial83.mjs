// Adversarial regressions for the Cloudflare provider, pass 83, on Miniflare
// (as test/adversarial80.mjs). Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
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
// ADV83-CF1: the object's alarm takes every due timer out of storage (shem-cloudflare.ts \`alarm\`: \`storage.delete(k)\`
// for each, in the listing loop) before it sends any of them (the \`for (const t of due)\` loop after it). An object cut
// off while the alarm is sending (evicted, or its process killed) has lost the timers not yet sent: they are in no
// timer, outbox or alarm, and never fire. Here 400 sleeps of one time each bump a counter as they end; the object is
// cut off once the first has; after a restart, and a new sleep that runs the alarm again, most never end.
const Many = Actor.define("many83cf", { methods: { go: { argument: { n: Schema.Number, t: Schema.Number }, result: Schema.Number }, bump: {}, count: { result: Schema.Number } } })
const many = Actor.implement(Many)({
  state: Schema.Number, on: { start: () => ({ state: 0 }) },
  methods: {
    bump: ({ state }) => ({ state: state + 1 }),
    count: ({ state, succeed }) => [succeed(state)],
    go: Method.implement(Many.methods.go)({
      state: Schema.Struct({ n: Schema.Number, t: Schema.Number, done: Schema.Number }),
      calls: { ties: Call.many(Timer.Sleep), bump: Call.one(Many.methods.bump) },
      on: {
        start: ({ argument: { n, t }, request }) => ({ state: { n, t, done: 0 }, do: Array.from({ length: n }, (_, i) => request.ties({ millis: t }, { key: String(i) })) }),
        response: { ties: ({ state, request, self, succeed, trigger }) => ({ state: { ...state, done: state.done + 1 }, do: [trigger.bump(undefined, self), ...(state.done + 1 === state.n ? [succeed(state.n)] : [])] }) }
      }
    })
  }
})
// (go started by another actor's trigger: no caller over a request waits on it, so none is gone when the runtime is
// cut off and none fences it; started by the test's call, the call's lease ran out, 10 s after the cut, on a loaded
// machine before the restart had done all, and the call was let go short)
const Start = Actor.define("start83cf", { methods: { kick: { argument: { n: Schema.Number, t: Schema.Number } } } })
const start = Actor.implement(Start)({ calls: { go: Call.one(Many.methods.go) }, methods: { kick: ({ argument, trigger }) => [trigger.go(argument, Actor.idFor(Many)())] } })
const { ShemActor, worker } = host({ actors: [many, start] })
export { ShemActor }
export default worker
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv83-")), "worker.mjs")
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

await check("ADV83-CF1 timers an alarm cut off mid-send had taken out of storage still fire after a restart", async () => {
  const dir = tempDir(join(tmpdir(), "shem-cf-adv83-store-"))
  const key = encodeURIComponent("arg:")
  const N = 400
  const first = make(dir)
  assert.equal(await post(first, `/start83cf/${key}/kick`, JSON.stringify({ n: N, t: 1500 }), 60000), "200 null")
  // cut off once the alarm has begun sending (the first sleep has ended)
  let seen = "200 0"
  for (let i = 0; i < 400 && seen === "200 0"; i++) { await sleep(10); seen = await read(first, `/many83cf/${key}/count`) }
  assert.notEqual(seen, "200 0", "the control: the alarm sent nothing in 4 s, so the cut would not fall mid-send")
  await first.dispose()
  const second = make(dir)
  try {
    // a new sleep sets the alarm again: every timer still stored fires with it
    assert.equal(await post(second, `/many83cf/${key}/go`, JSON.stringify({ n: 1, t: 100 }), 30000), "200 1")
    await sleep(3000)
    assert.equal(await read(second, `/many83cf/${key}/count`), `200 ${N + 1}`, `cut off at ${seen}: timers the alarm had taken out were lost`)
  } finally { await second.dispose() }
})
process.exit(failed ? 1 : 0)
