// Adversarial regressions for the Cloudflare provider, pass 79, on Miniflare
// (as test/adversarial78.mjs). Each check prints `ok - <name>` or
// `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"
// (requests over connections kept open, test/send.mjs; what an object has stored, by long poll, test/store-peek.mjs)
import { send } from "./send.mjs"
import { look, settle, until } from "./store-peek.mjs"

const source = `
import { Effect, Layer, Schema, Exit } from "effect"
import { Actor, Fn, Timer, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
import { peekable, withStorePeek } from "../test/store-peek-worker.mjs"
// ADV79-CF1: a timer is stored only when the object's outbox is flushed, after the snapshot that holds its sleep
// (shem-cloudflare.ts: transport.schedule pushes onto \`outbox\`, flushed outside the lock behind the turn's other
// sends). Here the turn also calls a function whose Layer takes 1.5 s to build (\`send\` awaits \`functionContext()\`),
// so the sleep's timer waits behind it. An eviction then (the object reset; the snapshot already saved) loses the
// timer: the restored object re-runs the function call, but its sleep never ends, and the invocation waits for ever.
// (audit 6: the function call is held, below, not raced: in the first runtime a function object answers nothing, so
// what the turn sent after its call waits behind it for as long as the test needs, and the cut comes once the turn is
// stored; at fixed times, its sends had long gone, and the check passed with the bug put back)
const Warm = Fn.define("warm79cf", { argument: Schema.Number, result: Schema.Number })
const warm = Layer.unwrap(Effect.as(Effect.sleep("1500 millis"), Fn.implement(Warm)((n) => Effect.succeed(n))))
const Napper = Actor.define("napper79cf", { methods: { go: { result: Schema.String }, peek: { result: Schema.String } } })
const napper = Actor.implement(Napper)({
  state: Schema.Array(Schema.String),
  methods: {
    go: Method.implement(Napper.methods.go)({
      calls: { f: Call.one(Warm), t: Call.one(Timer.Sleep) },
      on: {
        start: ({ request }) => [request.f(1), request.t({ millis: 300 })],
        response: { f: () => [], t: ({ succeed }) => [succeed("slept")] }
      }
    }),
    peek: ({ state, succeed }) => [succeed(JSON.stringify(state))]
  },
  on: { start: () => ({ state: [] }), ended: { go: ({ state, outcome }) => ({ state: [...state, Exit.isSuccess(outcome) ? String(outcome.value) : "ended"] }) } }
})
// ADV79-CF2: a timer set, as the alarm that just fired ends, for that alarm's own millisecond is lost: a sleep of 0 ms
// (or less, read as 0) started when an alarm's timer ends falls due at once (\`at = now\`, the clock still at the
// alarm's time), its timer is stored and \`setAlarm(Math.ceil(at))\` asks for the very time of the alarm being
// handled (\`schedule\`: \`getAlarm()\` is null by then), which the runtime drops as that alarm completes. No alarm
// runs again, and the sleep never ends. A loop of zero-length sleeps (a recurring schedule catching up) hangs.
const Loop = Actor.define("loop79cf", { methods: { go: { argument: Schema.Number, result: Schema.Number } } })
const loop = Actor.implement(Loop)({
  methods: {
    go: Method.implement(Loop.methods.go)({
      state: Schema.Struct({ n: Schema.Number, left: Schema.Number }),
      calls: { t: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => ({ state: { n: 0, left: argument }, do: [request.t({ millis: 0 })] }),
        response: { t: ({ state, request, succeed }) => state.n + 1 >= state.left ? [succeed(state.n + 1)] : { state: { ...state, n: state.n + 1 }, do: [request.t({ millis: 0 })] } }
      }
    })
  }
})
// ADV79-CF3: as ADV79-CF1, for a request to another actor made in that turn: it waited in memory behind the function
// call, and an eviction lost it (a restored object re-sent only its function calls); kept with the snapshot, it goes
// once the object is restored, and once only.
const Tally = Actor.define("tally79cf", { methods: { bump: { result: Schema.Number }, count: { result: Schema.Number } } })
const tally = Actor.implement(Tally)({
  state: Schema.Number, on: { start: () => ({ state: 0 }) },
  methods: { bump: ({ state, succeed }) => ({ state: state + 1, do: [succeed(state + 1)] }), count: ({ state, succeed }) => [succeed(state)] }
})
const Bumper = Actor.define("bumper79cf", { methods: { go: { result: Schema.Number }, peek: { result: Schema.Number } } })
const bumper = Actor.implement(Bumper)({
  methods: {
    go: Method.implement(Bumper.methods.go)({
      calls: { f: Call.one(Warm), b: Call.one(Tally.methods.bump) },
      on: { start: ({ request }) => [request.f(1), request.b(undefined, Actor.idFor(Tally)())], response: { f: () => [], b: ({ response, succeed }) => [succeed(Exit.isSuccess(response) ? response.value : -1)] } }
    }),
    peek: ({ succeed }) => [succeed(0)]
  }
})
// (go started by another actor's trigger: no caller over a request waits on it, so none is gone when the runtime is
// cut off and none fences it; started by the test's call, a loaded machine could let the call go before it ended)
const Start = Actor.define("start79cf", { methods: { napper: {}, bumper: {} } })
const start = Actor.implement(Start)({
  calls: { nap: Call.one(Napper.methods.go), bump: Call.one(Bumper.methods.go) },
  methods: { napper: ({ trigger }) => [trigger.nap(undefined, Actor.idFor(Napper)())], bumper: ({ trigger }) => [trigger.bump(undefined, Actor.idFor(Bumper)())] }
})
const hosted = host({ actors: [napper, loop, tally, bumper, start], functions: warm })
// (in the first runtime a function object holds what it is sent, unanswered, until the runtime is cut off; the second,
// \`OPEN\`, lets it through)
class Holding extends hosted.ShemActor {
  async fetch(request) {
    if (!this.env.OPEN && new URL(request.url).pathname === "/fn") await new Promise(() => {})
    return super.fetch(request)
  }
}
// (what an object has stored, read without waking its actor: test/store-peek-worker.mjs)
export const ShemActor = peekable(Holding)
export default withStorePeek(hosted.worker)
`
const out = join(tempDir(join(tmpdir(), "shem-cf-adv79-")), "worker.mjs")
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
// (started by start79cf's trigger, which then leaves start79cf's outbox; cut once \`ready\` holds for what \`name\` has
// stored, its function call held in its outbox)
const cutOnce = async (mf, method, name, ready, what) => {
  assert.equal(await post(mf, `/start79cf/${encodeURIComponent("arg:")}/${method}`, 60000), "200 null")
  await until(mf, "start79cf/arg:", (s) => !s.keys.out, "start79cf's trigger sent")
  return until(mf, name, ready, what)
}

await check("ADV79-CF1 a sleep started in a turn whose function call's Layer is still building survives an eviction", async () => {
  const dir = tempDir(join(tmpdir(), "shem-cf-adv79-store-"))
  const key = encodeURIComponent("arg:")
  const first = make(dir, false)
  // (\`ended\` records the invocation's end; cut once the turn that called the function and started the sleep is stored)
  await cutOnce(first, "napper", "napper79cf/arg:", (s) => (s.outbox.function ?? 0) > 0, "napper's turn stored")
  await first.dispose()
  const second = make(dir)
  try {
    await read(second, `/napper79cf/${key}/peek`)   // the object is restored (it re-runs the function call)
    // (until its state holds "slept", or neither it nor anything napper has stored changes for 10 s)
    await settle(second, ["napper79cf/arg:"], async () => { const s = await look(second, "napper79cf/arg:", ["slept"]); return { value: s.stamp, done: s.found.slept === true } })
    assert.equal(await read(second, `/napper79cf/${key}/peek`), `200 "[\\"slept\\"]"`, "the invocation's sleep never ended after the eviction")
  } finally { await second.dispose() }
})
await check("ADV79-CF2 a loop of zero-length sleeps ends (each timer set as the alarm before it ends)", async () => {
  const mf = make(tempDir(join(tmpdir(), "shem-cf-adv79-loop-")))
  try {
    const ac = new AbortController()
    const t = setTimeout(() => ac.abort(), 8000)
    let got = "waiting"
    try {
      const r = await mf.dispatchFetch(`http://shem/loop79cf/${encodeURIComponent("arg:")}/go`, { method: "POST", body: "40", signal: ac.signal })
      got = `${r.status} ${await r.text()}`
    } catch { /* still waiting */ } finally { clearTimeout(t) }
    assert.equal(got, "200 40", "40 sleeps of 0 ms in a row did not end in 8 seconds")
  } finally { await mf.dispose() }
})
await check("ADV79-CF3 a request to another actor made in a turn whose function call's Layer is still building survives an eviction, and arrives once", async () => {
  const dir = tempDir(join(tmpdir(), "shem-cf-adv79-store-"))
  const key = encodeURIComponent("arg:")
  const first = make(dir, false)
  // (cut once the turn that called the function and sent the bump is stored, the bump held behind the call)
  await cutOnce(first, "bumper", "bumper79cf/arg:", (s) => (s.outbox.tally79cf ?? 0) > 0, "bumper's turn stored")
  await first.dispose()
  const second = make(dir)
  try {
    await read(second, `/bumper79cf/${key}/peek`)   // the object is restored (it sends again what had not gone)
    // (until the bump has arrived, or nothing has moved for 10 s; then until nothing moves for 3 s, a second arrival
    // given its time)
    const count = async () => { const value = await read(second, `/tally79cf/${key}/count`); return { value, done: value === "200 1" } }
    const arrived = await settle(second, ["bumper79cf/arg:"], count)
    assert.equal(arrived, "200 1", "the bump was lost")
    const after = await settle(second, ["bumper79cf/arg:"], async () => ({ ...(await count()), done: false }), { still: 3 })
    assert.equal(after, "200 1", "the bump arrived twice")
  } finally { await second.dispose() }
})
await check("ADV79-CF4 a numbered wire sent again (a restored sender's outbox) is applied once", async () => {
  const mf = make(tempDir(join(tmpdir(), "shem-cf-adv79-dup-")))
  try {
    const ns = await mf.getDurableObjectNamespace("SHEM")
    const name = "tally79cf/arg:"
    const deliver = (handle, seq) => ns.get(ns.idFromName(name)).fetch("https://shem/deliver", { method: "POST",
      body: JSON.stringify({ name, from: "bumper79cf/arg:", seq, wire: { t: "invoke", handle, method: "bump", argument: null, key: handle, replyTo: { kind: "void" } } }) }).then((r) => r.text())
    await deliver("h1", 1)
    await deliver("h1-again", 1)   // the same send again (its handle aside): dropped
    await deliver("h2", 2)
    await deliver("h1-late", 1)    // an earlier one, after a later one: dropped
    assert.equal(await read(mf, `/tally79cf/${encodeURIComponent("arg:")}/count`), "200 2")
  } finally { await mf.dispose() }
})
process.exit(failed ? 1 : 0)
