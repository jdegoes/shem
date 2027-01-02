// What an object holds for a streaming caller over HTTP is bounded, on Miniflare. The Worker acknowledges the elements
// it has passed on, every 32 (`ACK_EVERY`) or 1,000,000 characters, in one request per object with any ends it has
// read, and the object lets them go: a function call's run holds in memory only the elements its caller may yet miss,
// an actor's invocation keeps in storage only those, so a long stream holds a few dozen, not all it has yielded. A run
// whose caller is cut off holds at most 10,000 elements and 8,000,000 characters of their JSON for it, one element alone
// however long; one that would hold more waits for room, as a stream on memory waits for its consumer: the caller, back,
// is given every element, each once, however long it was cut off while its liveness lease is renewed; once its lease
// lapses (10 s unrenewed, as on Effect Cluster) its call is fenced, the run interrupted. (Then one away past 15
// minutes was let go whatever its liveness, and the run went on to its end.) (A run held every element it had answered until it ended: an endless stream grew
// without bound. Then it held up to one element past 8,000,000 characters: it checked for room before an element, not
// with it. And a run waiting for room for a long element after a few short ones, fewer than the caller acknowledges at
// a time, waited for ever with its caller attached: now it asks the caller to acknowledge, `{"ack": true}`, audit 5.)
// An actor's object, whose turns wait for room too, is checked in `actor-stream-bounds.mjs` and `actor-backpressure.mjs`.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { monitorEventLoopDelay } from "node:perf_hooks"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { dispatch, newPoll, pollWith } from "./long-poll.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Effect, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Method, Timer } from "shem"
import { host } from "./shem-cloudflare.js"
import { withLongPoll } from "../test/long-poll-worker.mjs"
// (\`count\` elements of \`size\` characters, a pause of 2 ms every \`every\`, then its end; with \`first\`, the call's first
// run yields nothing, waiting until its object is evicted, so its caller, cut off, has heard nothing of it, and the run
// after the eviction streams them. (It waited \`first\` ms: a check that evicted later, beside a busy machine, cut off a
// caller that had heard elements of the run lost, and so rightly heard interruption, 2026-12-15.))
const Many = Fn.define("manysb", { argument: { id: Schema.String, count: Schema.Number, size: Schema.Number, every: Schema.Number, first: Schema.optionalKey(Schema.Boolean) }, emits: Schema.String, result: Schema.Number })
const many = Fn.implement(Many)(({ id, count, size, every, first }) => Ch.suspend(() => {
  const run = { id, done: false, yielded: 0 }
  ;(globalThis.__runsSb ??= []).push(run)
  return Ch.fromAsyncIterable((async function* () {
    const filler = "x".repeat(Math.max(0, size - 8))
    if (first && globalThis.__runsSb.filter((r) => r.id === id).length === 1) await new Promise(() => {})
    for (let i = 0; i < count; i++) { if (i % every === 0) await new Promise((r) => setTimeout(r, 2)); run.yielded = i + 1; yield String(i).padStart(8, "0") + filler }
    run.done = true
    return count
  })(), (e) => e)
}))
// (an element of each size in \`sizes\`, in order, then how many)
const Sized = Fn.define("sizedsb", { argument: { sizes: Schema.Array(Schema.Number) }, emits: Schema.String, result: Schema.Number })
const sized = Fn.implement(Sized)(({ sizes }) => Ch.suspend(() => Ch.fromAsyncIterable((async function* () {
  for (const [i, size] of sizes.entries()) yield String(i).padStart(8, "0") + "x".repeat(Math.max(0, size - 8))
  return sizes.length
})(), (e) => e)))
// (an actor's stream: one element a turn, each after a timer of 0 ms, \`to\` of them, then its end)
const Ticker = Actor.define("tickersb", { make: { n: Schema.String }, methods: {
  ticks: { argument: { to: Schema.Number }, emits: Schema.Number, result: Schema.String } } })
const ticker = Actor.implement(Ticker)({
  methods: {
    ticks: Method.implement(Ticker.methods.ticks)({
      state: Schema.Struct({ at: Schema.Number, to: Schema.Number }),
      calls: { timer: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => ({ state: { at: 0, to: argument.to }, do: [request.timer({ millis: 0 })] }),
        response: { timer: ({ state, emit, request, succeed }) => state.at + 1 >= state.to
          ? [emit(state.at + 1), succeed("ticked")]
          : { state: { ...state, at: state.at + 1 }, do: [emit(state.at + 1), request.timer({ millis: 0 })] } }
      }
    })
  }
})
const hosted = host({ actors: [ticker], functions: Layer.mergeAll(many, sized) })
const objects = (globalThis.__objectsSb ??= new Map())
const handles = (globalThis.__handlesSb ??= new Map())
const refused = (globalThis.__refusedSb ??= new Map())
// (the refusals' idempotency keys seen: a second delivery of one, sent again over a connection workerd closed unread,
// test/send.mjs, is answered without setting its refusal again)
const refuseKeys = (globalThis.__refuseKeysSb ??= new Set())
// (the clock moved on by \`skew\` ms, as the time a caller stays away)
const realNow = Date.now.bind(Date)
const clock = (globalThis.__clockSb ??= { skew: 0 })
Date.now = () => realNow() + clock.skew
// (what the objects did about a cut-off caller's lease, by real time: each call opened with its lease, each renewal as
// its lease's object took it, each lease read and away stamp, each lease check, alarm, attach (refused or let through)
// and eviction, and each fence with its inputs; printed for a check that fails, \`/trace\`)
const trace = (globalThis.__traceSb ??= [])
const note = (e) => { trace.push({ ...e, at: realNow() }) }
const leaseObjOf = (env, lease) => lease ? env.SHEM.idFromName(\`shem.lease/\${lease}\`).toString() : ""
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(state, env); this.cut = state; this.obj = state.id.toString() }
  fnCall(wire, signal, lease) { note({ ev: "fncall", obj: this.obj, handle: wire.handle, lease: lease ?? "", leaseObj: leaseObjOf(this.env, lease) }); return super.fnCall(wire, signal, lease) }
  async renewLease() { note({ ev: "renew", obj: this.obj }); return super.renewLease() }
  async leaseAt(lease) { const leased = await super.leaseAt(lease); note({ ev: "leaseAt", obj: this.obj, leaseObj: leaseObjOf(this.env, lease), leased: leased === undefined ? "unread" : leased }); return leased }
  async awayStamp(h) { const since = await super.awayStamp(h); note({ ev: "away", obj: this.obj, handle: h, since: since === undefined ? "none" : since }); return since }
  async checkLeases() { note({ ev: "checkLeases", obj: this.obj, waiters: [...this.waiters.keys()] }); return super.checkLeases() }
  async fence(h, fn) { note({ ev: "FENCE", obj: this.obj, handle: h, fn, attached: this.waiters.has(h) }); return super.fence(h, fn) }
  async alarm() { note({ ev: "alarm", obj: this.obj }); return super.alarm() }
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/fnattach") { const h = (await request.clone().json()).handle; note({ ev: "attach", obj: this.obj, handle: h, refused: Date.now() < (refused.get(handles.get(h)) ?? 0) }) }
    if (url.pathname === "/evict") note({ ev: "evict", obj: this.obj })
    if (url.pathname === "/evict") { this.cut.abort("evicted"); return new Response("evicted") }
    if (url.pathname === "/keys") return Response.json([...(await this.cut.storage.list()).keys()])
    // (what its runs hold for their callers: elements, and characters of JSON)
    if (url.pathname === "/held") {
      let count = 0, chars = 0
      for (const r of this.runs.values()) { const items = r.replay?.items ?? r.out ?? []; count += items.length; chars += items.reduce((n, v) => n + JSON.stringify(v).length, 0) }
      return Response.json({ count, chars })
    }
    if (url.pathname === "/fncall") { const w = (await request.clone().json()).wire; objects.set(w.argument.id, this.cut.id.toString()); handles.set(w.handle, w.argument.id) }
    if (url.pathname === "/fnattach") {
      const id = handles.get((await request.clone().json()).handle)
      if (Date.now() < (refused.get(id) ?? 0)) return new Response(new ReadableStream({ start: (c) => c.error(new Error("cut off")) }))
    }
    if (url.pathname !== "/fnattach") return super.fetch(request)
    const h = (await request.clone().json()).handle, r = await super.fetch(request)
    note({ ev: "attached", obj: this.obj, handle: h, status: r.status })
    return r
  }
}
const toObject = (env, id, path) => env.SHEM.get(env.SHEM.idFromString(objects.get(id))).fetch("https://shem" + path, { method: "POST", body: "{}" })
// (its looks at an object answered as they change: \`/__poll\`, test/long-poll.mjs)
export default withLongPoll({
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname === "/runs") return new Response(JSON.stringify(globalThis.__runsSb ?? []))
    if (url.pathname === "/trace") return new Response(JSON.stringify({ trace, handles: [...handles] }))
    if (url.pathname.startsWith("/skew/")) { clock.skew = Number(url.pathname.slice("/skew/".length)); return new Response("skewed") }
    if (url.pathname.startsWith("/refuse/")) { const [id, ms] = url.pathname.slice("/refuse/".length).split("/"); const key = request.headers.get("idempotency-key"); if (key !== null && refuseKeys.has(key)) return new Response("refused"); if (key !== null) refuseKeys.add(key); refused.set(id, Date.now() + Number(ms)); note({ ev: "refuse", handle: [...handles].find(([, i]) => i === id)?.[0] }); return new Response("refused") }
    // (how long object \`id\`'s reconnects are refused from now, in ms, or none: SB-CF8)
    if (url.pathname.startsWith("/refusal/")) return new Response(String((refused.get(url.pathname.slice("/refusal/".length)) ?? Date.now()) - Date.now()))
    if (url.pathname.startsWith("/evictfn/")) { try { await toObject(env, url.pathname.slice("/evictfn/".length), "/evict") } catch {} return new Response("evicted") }
    if (url.pathname.startsWith("/held/")) { const id = url.pathname.slice("/held/".length); return objects.has(id) ? toObject(env, id, "/held") : Response.json({ count: 0, chars: 0 }) }
    if (url.pathname.startsWith("/fnkeys/")) return toObject(env, url.pathname.slice("/fnkeys/".length), "/keys")
    if (url.pathname.startsWith("/keys/")) return env.SHEM.get(env.SHEM.idFromName(decodeURIComponent(url.pathname.slice("/keys/".length)))).fetch("https://shem/keys", { method: "POST", body: "{}" })
    return hosted.worker.fetch(request, env, ctx)
  }
})
`
const dir = tempDir(join(tmpdir(), "shem-cf-sb-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: process.env.SHEM_CF_SRC ?? new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", "enable_request_signal"],
  durableObjects: { SHEM: "ShemActor" }
})
const loopDelay = monitorEventLoopDelay({ resolution: 20 })
loopDelay.enable()
let failed = false
const report = (name, e) => {
  if (e === undefined) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// (the whole answer, its body too, within `ms`, or a failure: a body that hangs fails its check, never the run; over a
// connection kept open, and within a wait's look a long poll: test/long-poll.mjs)
// (a read goes as a GET, `read`: send sends it again if workerd closed its kept-open connection unread, ticket 540;
// a write as a POST, sent once unless it carries its own idempotency key)
const post = async (path, body = "", ms = 10000, headers = {}) => ask(path, { method: "POST", body, headers }, ms)
const read = async (path, ms = 10000) => ask(path, { method: "GET" }, ms)
const ask = async (path, init, ms) => {
  let timer
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`no whole answer to ${path} in ${ms / 1000} s`)), ms) })
  const answer = (async () => {
    const r = await dispatch(mf, `http://shem${path}`, { ...init, signal: AbortSignal.timeout(ms) })
    return { status: r.status, text: await r.text() }
  })()
  answer.catch(() => {})
  try { return await Promise.race([answer, late]) } finally { clearTimeout(timer) }
}
/** A refusal of object `id`'s reconnects for `ms`, carrying its own idempotency key: harmless to deliver twice. */
let refusals = 0
const refuse = (id, ms) => post(`/refuse/${id}/${ms}`, "", 10000, { "idempotency-key": `refuse-${process.pid}-${++refusals}` })
/** The most `probe` reports while `work` runs, polled every `ms`. */
const peakWhile = async (work, probe, ms = 25) => {
  let peak = { count: 0, chars: 0 }, running = true
  const polling = (async () => { while (running) { try { const p = await probe(); peak = { count: Math.max(peak.count, p.count), chars: Math.max(peak.chars, p.chars) } } catch {} await sleep(ms) } })()
  try { return { result: await work, peak } } finally { running = false; await polling }
}
const held = async (id) => JSON.parse((await read(`/held/${id}`)).text)
// (once call `id`'s first run has begun: what follows cuts off a caller whose call is running, not one still on its way
// to its object; a fixed 300 ms after the post was not enough beside a full test-all run on 2026-12-15, whose SB-CF3 cut
// the caller off before its run began, so the call ran once and `/runs` held one run, not two)
const begun = async (id) => {
  const by = Date.now() + 30000
  while (!JSON.parse((await read("/runs")).text).some((r) => r.id === id)) {
    if (Date.now() > by) throw new Error(`call ${id}'s run had not begun 30 s after it was posted`)
    await sleep(25)
  }
}
const saved = console.error
try {
  console.error = () => {}
  const checks = [
    ["SB-CF8 a refusal delivered twice with one idempotency key, as send sends again a request whose connection workerd closed unread, is set once: the second delivery leaves it as the first set it", async () => {
      // (the second delivery asks for a far longer refusal, so a second setting shows; then another key's refusal,
      // the control that a delivery with a new key does set it)
      const key = `refuse-twice-${process.pid}`
      assert.equal((await post("/refuse/twice/20000", "", 10000, { "idempotency-key": key })).text, "refused")
      assert.equal((await post("/refuse/twice/3600000", "", 10000, { "idempotency-key": key })).text, "refused")
      const once = Number((await read("/refusal/twice")).text)
      assert.ok(once > 0 && once <= 20000, `a second delivery of the refusal's key set it again: refused for ${once} ms more, not at most 20000`)
      assert.equal((await post("/refuse/twice/3600000", "", 10000, { "idempotency-key": `${key}-new` })).text, "refused")
      const again = Number((await read("/refusal/twice")).text)
      assert.ok(again > 20000, `the control: a refusal with a new key did not set it (refused for ${again} ms more)`)
    }],
    ["SB-CF1 a function's stream of 3,000 elements to a connected caller: the caller hears each once, in order, then the end, while the run holds at most a few acknowledgement batches (not all 3,000)", async () => {
      const { result, peak } = await peakWhile(post("/fn/manysb", JSON.stringify({ id: "long", count: 3000, size: 10, every: 20 }), 120000), () => held("long"))
      assert.equal(result.status, 200)
      const lines = result.text.trim().split("\n")
      assert.equal(lines.length, 3001)
      lines.slice(0, 3000).forEach((l, i) => assert.equal(JSON.parse(l).element, String(i).padStart(8, "0") + "xx", `element ${i}`))
      assert.equal(lines[3000], '{"result":3000}')
      console.log(`  (the run held ${peak.count} element(s) at its peak)`)
      assert.ok(peak.count > 0 && peak.count <= 300, `the run held ${peak.count} element(s) at its peak`)
      await sleep(300)
      const keys = JSON.parse((await read("/fnkeys/long")).text)
      assert.deepEqual(keys.filter((k) => /^(cend|cexp|cout):/.test(k)), [], `kept after its caller took its end: ${JSON.stringify(keys)}`)
    }],
    ["SB-CF2 an actor's stream of 300 elements, one a turn, to a connected caller: each once, then the end, while the actor's object keeps at most a few acknowledgement batches of them, and nothing once the caller has its end", async () => {
      const name = 'tickersb/arg:{"n":"a"}'
      const keys = async () => { const ks = JSON.parse((await post(`/keys/${encodeURIComponent(name)}`)).text); return { count: ks.filter((k) => k.startsWith("cout:")).length, chars: 0 } }
      const { result, peak } = await peakWhile(post(`/tickersb/${encodeURIComponent('arg:{"n":"a"}')}/ticks`, '{"to":300}', 120000), keys, 50)
      assert.equal(result.status, 200)
      assert.equal(result.text, Array.from({ length: 300 }, (_, i) => `{"element":${i + 1}}\n`).join("") + '{"result":"ticked"}\n')
      console.log(`  (the actor kept ${peak.count} element(s) at its peak)`)
      assert.ok(peak.count <= 100, `the actor's object kept ${peak.count} element(s) at its peak`)
      await sleep(300)
      assert.equal((await keys()).count, 0, "elements kept after the caller had its end")
    }],
    ["SB-CF3 a caller cut off (its function object evicted, every reconnect refused for 15 s) while the call, run again, streams 12,000,000 characters: the run holds at most 8,000,000 and waits for room; the caller, back, hears every element once, then the end", async () => {
      const answer = post("/fn/manysb", JSON.stringify({ id: "cap", count: 120, size: 100000, every: 1, first: true }), 120000)
      await begun("cap")
      assert.equal((await refuse("cap", 15000)).text, "refused")
      assert.equal((await post("/evictfn/cap")).text, "evicted")
      // (run again from the alarm about 10 s in, it streams while its caller is away)
      const { result, peak } = await peakWhile(answer, () => held("cap"), 100)
      console.log(`  (the run held ${peak.chars} characters at its peak)`)
      assert.ok(peak.chars > 0 && peak.chars <= 8_000_000, `the run held ${peak.chars} characters at its peak`)
      assert.equal(result.status, 200)
      const lines = result.text.trim().split("\n")
      assert.equal(lines.length, 121, result.text.slice(-200))
      lines.slice(0, 120).forEach((l, i) => assert.equal(JSON.parse(l).element.slice(0, 8), String(i).padStart(8, "0"), `element ${i}`))
      assert.equal(lines[120], '{"result":120}')
      const runs = JSON.parse((await read("/runs")).text).filter((r) => r.id === "cap")
      assert.deepEqual(runs.map((r) => r.done), [false, true], "the call did not go on to its end")
    }],
    ["SB-CF5 an element longer than 8,000,000 characters, to a caller cut off: the run holds it alone and waits for room for the next; the caller, back, hears every element once, then the end", async () => {
      const answer = post("/fn/manysb", JSON.stringify({ id: "alone", count: 3, size: 9000000, every: 1, first: true }), 120000)
      await begun("alone")
      assert.equal((await refuse("alone", 15000)).text, "refused")
      assert.equal((await post("/evictfn/alone")).text, "evicted")
      const { result, peak } = await peakWhile(answer, () => held("alone"), 100)
      assert.equal(peak.count, 1, `the run held ${peak.count} element(s) at its peak`)
      assert.equal(result.status, 200)
      const lines = result.text.trim().split("\n")
      assert.equal(lines.length, 4)
      lines.slice(0, 3).forEach((l, i) => assert.equal(JSON.parse(l).element.slice(0, 8), String(i).padStart(8, "0"), `element ${i}`))
      assert.equal(lines[3], '{"result":3}')
    }],
    ["SB-CF6 a run waiting for room for a long element after two short ones, fewer than its connected caller acknowledges at a time (two of 300,000 characters held, then one of 7,800,000): it asks the caller to acknowledge, and goes on to its end", async () => {
      const sizes = [300_000, 300_000, 7_800_000, 10]
      const got = await post("/fn/sizedsb", JSON.stringify({ sizes }), 30000)
      assert.equal(got.status, 200, got.text.slice(-200))
      const lines = got.text.trim().split("\n").map((l) => JSON.parse(l))
      assert.deepEqual(lines.slice(0, -1).map((l) => [l.element.slice(0, 8), l.element.length]), sizes.map((size, i) => [String(i).padStart(8, "0"), size]))
      assert.deepEqual(lines.at(-1), { result: sizes.length })
    }]
  ]
  // (a failing check's call, as the objects saw it: its events, its objects' alarms, evictions and lease checks, and its
  // lease's renewals and reads, by time from its opening)
  const traceOf = async (id) => {
    const { trace: all, handles } = JSON.parse((await read("/trace")).text)
    const handle = handles.find(([, i]) => i === id)?.[0]
    const open = all.find((e) => e.ev === "fncall" && e.handle === handle)
    if (open === undefined) return "  (no trace: its call was not seen opening)"
    const objs = new Set(all.filter((e) => e.handle === handle).map((e) => e.obj))
    const t = (x) => typeof x === "number" ? `+${((x - open.at) / 1000).toFixed(2)} s` : String(x)
    const mine = all.filter((e) => e.handle === handle || (e.handle === undefined && objs.has(e.obj) && ["alarm", "evict", "checkLeases"].includes(e.ev)) ||
      (e.ev === "leaseAt" && e.leaseObj === open.leaseObj) || (e.ev === "renew" && e.obj === open.leaseObj))
    return mine.map((e) => `  ${t(e.at)} ${e.ev}` + ({
      fncall: () => ` lease ${e.lease === "" ? "none" : "given"}`, leaseAt: () => ` renewed ${t(e.leased)}`, away: () => ` since ${t(e.since)}`,
      attach: () => ` refused ${e.refused}`, attached: () => ` answered ${e.status}`, FENCE: () => ` fn ${e.fn}, attached ${e.attached}`, checkLeases: () => ` attached ${e.waiters.includes(handle)}`
    }[e.ev]?.() ?? "")).join("\n")
  }
  await Promise.all(checks.map(async ([name, f]) => {
    try { await f(); report(name) } catch (e) {
      report(name, e)
      const id = /^SB-CF3/.test(name) ? "cap" : /^SB-CF5/.test(name) ? "alone" : undefined
      if (id !== undefined) console.log(`  (what the objects did about its call, from its opening:)\n${await traceOf(id).catch((x) => `  (no trace: ${x})`)}`)
      // (whether this process stalled, ticket 540: a request that fails some seconds in may have waited on this
      // process's own event loop, not on the runtime)
      console.log(`  (this process's longest event-loop delay so far: ${Math.round(loopDelay.max / 1e6)} ms)`)
    }
  }))
  // (alone, after the rest: it moves the clock)
  const release = "SB-CF4 a caller cut off for good while the call, run again, streams more than the run may hold: the run waits for room while the caller lives (its lease renewed, past the lease's 10 s); once the caller gives up (past its mid-call bound, the clock moved on) it hears Unavailable (Unconfirmed, ran), its lease lapses, and the call is fenced: the run interrupted, what it held let go, the call forgotten"
  try {
    const answer = post("/fn/manysb", JSON.stringify({ id: "gone", count: 120, size: 100000, every: 1, first: true }), 120000)
    await begun("gone")
    assert.equal((await refuse("gone", 3600000)).text, "refused")
    assert.equal((await post("/evictfn/gone")).text, "evicted")
    // (the run again, about 10 s in, fills what it may hold and waits)
    await sleep(13000)
    const waiting = JSON.parse((await read("/runs")).text).filter((r) => r.id === "gone")
    assert.equal(waiting.length, 2, JSON.stringify(waiting))
    assert.ok(!waiting[1].done && waiting[1].yielded < 120, `the run did not wait for room: ${JSON.stringify(waiting[1])}`)
    assert.ok((await held("gone")).chars <= 8_000_000)
    assert.equal((await post("/skew/960000")).text, "skewed")
    // (it heard nothing of the call, whose first run yielded nothing: past its mid-call bound it hears Unavailable
    // (Unconfirmed, ran: true), as a caller whose object never answers does, test/start-bound.mjs and
    // reconnect-bounds.mjs RB-CF3; it heard interruption before the first-call bound)
    const got = await answer
    const last = JSON.parse(got.text.trim().split("\n").at(-1))
    assert.deepEqual([last.unavailable?.kind, last.unavailable?.name, last.unavailable?.reason?._tag, last.unavailable?.ran], ["function", "manysb", "Unconfirmed", true], `${got.status}: ${got.text.slice(-400)}`)
    // (its lease, no longer renewed, lapses 10 s on: the call fenced, its run interrupted and the call forgotten)
    const deadline = Date.now() + 40_000
    for (const heard = newPoll(); ;) {
      // (each look a long poll, answered once what the object keeps changes)
      if (!JSON.parse((await pollWith(heard, () => read("/fnkeys/gone"))).text).some((k) => k.startsWith("fcall:"))) break
      if (Date.now() > deadline) throw new Error("the call was never fenced")
    }
    const runs = JSON.parse((await read("/runs")).text).filter((r) => r.id === "gone")
    assert.deepEqual(runs.map((r) => r.done), [false, false], `the run was not interrupted: ${JSON.stringify(runs)}`)
    assert.equal((await held("gone")).count, 0)
    report(release)
  } catch (e) { report(release, e) }
  // (alone, after SB-CF4: it moves the clock further on)
  const hadSome = "SB-CF7 a caller that has had elements of the call, then cannot reach its object again past its mid-call bound, hears interruption, as a caller whose run was lost after it had an element does on every provider, not Unavailable Unconfirmed: the call had started"
  try {
    const answer = post("/fn/manysb", JSON.stringify({ id: "some", count: 1_000_000, size: 10, every: 1 }), 120000)
    // (its elements under way to the caller: the run has yielded more than the Worker passes on before its first)
    const deadline = Date.now() + 30_000
    while (!JSON.parse((await read("/runs")).text).some((r) => r.id === "some" && r.yielded > 200)) {
      if (Date.now() > deadline) throw new Error("the run yielded too little")
      await sleep(50)
    }
    assert.equal((await refuse("some", 3600000)).text, "refused")
    assert.equal((await post("/evictfn/some")).text, "evicted")
    await sleep(2000)
    assert.equal((await post("/skew/1920000")).text, "skewed")
    const got = await answer
    const lines = got.text.trim().split("\n")
    const elements = lines.filter((l) => l.startsWith('{"element"') || l.includes('"element":')).length
    assert.ok(elements > 0, `the control: the caller had no element before it gave up (${got.status}: ${got.text.slice(0, 200)})`)
    assert.match(lines.at(-1), /^\{"interrupted":true\}$/, `after ${elements} elements: ${got.status}: ${lines.at(-1).slice(0, 400)}`)
    report(hadSome)
  } catch (e) { report(hadSome, e) }
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
