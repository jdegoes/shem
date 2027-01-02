// Adversarial regressions for the Cloudflare provider, pass 80, on Miniflare
// (as test/adversarial79.mjs). Each check prints `ok - <name>` or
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
import { Schema, Exit } from "effect"
import { Actor, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
import { peekable, withStorePeek } from "../test/store-peek-worker.mjs"
// ADV80-CF1: a numbered wire the object already applied (a restored sender's outbox sends it again) is dropped
// before the object is loaded (shem-cloudflare.ts deliver: the \`from:\` check returns [] ahead of \`load\`), so a
// restored object woken only by such a wire neither sends its own stored outbox nor re-runs its function calls:
// the README says an evicted object sends its stored outbox when a wire next wakes it. Here the bumper's request to
// the tally waits in its outbox behind a request to another actor (sink80cf) that has not arrived; the object is
// evicted; the only wire that then reaches it is one it had applied already, and the request never goes.
// (audit 6: the request ahead is held, below, not raced: in the first runtime the sink's object takes nothing, so the
// bump waits behind it for as long as the test needs, and the cut comes once it is stored. It waited behind a function
// call whose Layer took 1.5 s, cut at a fixed time: by then it had gone, and the check passed with the bug put back;
// and a function call left running sets its object a watchdog alarm, pass 103, whose run sends the stored outbox
// too, so the wire's waking was not what the check saw.)
const Sink = Actor.define("sink80cf", { methods: { take: {} } })
const sink = Actor.implement(Sink)({ methods: { take: () => [] } })
const Tally = Actor.define("tally80cf", { methods: { bump: { result: Schema.Number }, count: { result: Schema.Number } } })
const tally = Actor.implement(Tally)({
  state: Schema.Number, on: { start: () => ({ state: 0 }) },
  methods: { bump: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }), count: ({ state, succeed }) => [succeed(state)] }
})
const Bumper = Actor.define("bumper80cf", { methods: { go: { result: Schema.Number }, peek: { result: Schema.Number } } })
const bumper = Actor.implement(Bumper)({
  methods: {
    go: Method.implement(Bumper.methods.go)({
      calls: { s: Call.one(Sink.methods.take), b: Call.one(Tally.methods.bump) },
      on: { start: ({ request, trigger }) => [trigger.s(undefined, Actor.idFor(Sink)()), request.b(undefined, Actor.idFor(Tally)())], response: { b: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] } }
    }),
    peek: ({ succeed }) => [succeed(0)]
  }
})
// (go started by another actor's trigger: no caller over a request waits on it, so none is gone when the runtime is
// cut off and none fences it; started by the test's call, a loaded machine could let the call go before it ended)
const Start = Actor.define("start80cf", { methods: { kick: {} } })
const start = Actor.implement(Start)({ calls: { go: Call.one(Bumper.methods.go) }, methods: { kick: ({ trigger }) => [trigger.go(undefined, Actor.idFor(Bumper)())] } })
const hosted = host({ actors: [tally, bumper, start, sink] })
// (in the first runtime the sink's object holds what it is sent, unanswered, until the runtime is cut off; the second,
// \`OPEN\`, lets it through)
class Holding extends hosted.ShemActor {
  async fetch(request) {
    if (!this.env.OPEN && new URL(request.url).pathname === "/deliver" && (await request.clone().json()).name?.startsWith("sink80cf/")) await new Promise(() => {})
    return super.fetch(request)
  }
}
// (what an object has stored, read without waking its actor: test/store-peek-worker.mjs)
export const ShemActor = peekable(Holding)
export default withStorePeek(hosted.worker)
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv80-")), "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const make = (persist, open = true) => new Miniflare({
  modules: true, scriptPath: out, modulesRoot: join(out, ".."), compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }, durableObjectsPersist: persist, bindings: open ? { OPEN: "1" } : {}
})
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.message ?? e).split("\n").join("\n  ")}`) }
}
// (`post`: a write, unkeyed, never sent again; `read`: a Shem method that only reads, sent with a key of its own,
// so `send` sends it again when workerd closed its kept-open connection unread, ticket 624)
const post = async (mf, path, ms = 5000, headers = {}) => {
  const ac = new AbortController()
  const t = setTimeout(() => ac.abort(), ms)
  try {
    const r = await send(mf, `http://shem${path}`, { method: "POST", /* write */ headers, signal: ac.signal })
    return `${r.status} ${await r.text()}`
  } catch (e) { return "waiting" } finally { clearTimeout(t) }
}
let reads = 0
const read = (mf, path) => post(mf, path, 5000, { "idempotency-key": `read-${process.pid}-${++reads}` })

await check("ADV80-CF1 a restored object woken only by a numbered wire it already applied sends its stored outbox", async () => {
  const dir = tempDir(join(tmpdir(), "shem-cf-adv80-store-"))
  const key = encodeURIComponent("arg:")
  const name = "bumper80cf/arg:"
  // a numbered wire from the tally's outbox (a one-turn peek, answered to no one), as a restored tally sends it again
  const numbered = async (mf, seq) => {
    const ns = await mf.getDurableObjectNamespace("SHEM")
    return ns.get(ns.idFromName(name)).fetch("https://shem/deliver", { method: "POST",
      body: JSON.stringify({ name, from: "tally80cf/arg:", seq, wire: { t: "invoke", handle: "h-peek", method: "peek", argument: null, key: "h-peek", replyTo: { kind: "void" } } }) }).then((r) => r.text())
  }
  const first = make(dir, false)
  // applied: the bumper's mark for the tally is 1 (and the bumper started by it: asked by the test's own call first,
  // the bumper kept that call's end for a reconnect and set an alarm to let it go, whose run sends the stored outbox)
  await numbered(first, 1)
  // its bump waits in the outbox behind the request to the sink (held): go started by start80cf's trigger, which then
  // leaves start80cf's outbox, and the cut made once the bump is stored
  assert.equal(await post(first, `/start80cf/${key}/kick`, 60000), "200 null")
  await until(first, "start80cf/arg:", (s) => !s.keys.out, "start80cf's trigger sent")
  await until(first, name, (s) => (s.outbox.tally80cf ?? 0) > 0, "the bump stored")
  await first.dispose()                           // evicted, the bump stored and not sent
  const second = make(dir)
  try {
    await numbered(second, 1)                     // the same wire again: the only one that wakes the bumper
    // (until the bump has arrived, or neither the tally's count nor what the bumper has stored changes for 10 s)
    const count = async () => { const value = await read(second, `/tally80cf/${key}/count`); return { value, done: value === "200 1" } }
    assert.equal(await settle(second, [name], count), "200 1", "the bumper's stored outbox was not sent when a wire woke it")
  } finally { await second.dispose() }
})
process.exit(failed ? 1 : 0)
