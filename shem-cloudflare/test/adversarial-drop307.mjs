// Decision 307 on Cloudflare (Miniflare): a stream's elements are delivered at least once until its end arrives; an
// element that arrives after its end is dropped. Each case delivers a stream's end before its last element, the
// reordering injected at the transport (the Durable Object's `send`, overridden in this test's subclass: it holds the
// last element and sends it after the end of its invocation; never through the public API's types), and checks that
// the element is dropped: no handler runs for it, `done` (or the caller's end) runs exactly once, no defect is logged,
// and nothing of it is stored (the objects' snapshots, their outboxes `out:`, the elements kept for calls `fin:`).
//
// Generation (decision 289): direction (an element yielded to a parent actor, to an outside call, or sent to a
// request) by whether the receiving object is evicted between the end and the late element (it is restored from its
// storage to take it); every applicable combination runs, and coverage is reported per shape. Not applicable: a
// receipt (Cloudflare has none), and evicting an outside call's object (its waiter lives in that object's memory).
//
// Before the fix nothing changed here: a late element from the same sender is numbered below the end, so its receiver
// drops it as applied (the sender's high-water mark); one sent to a request its callee has ended finds no route
// (host.ts); one for an outside call finds no waiter. This pins it.
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Schema, Exit } from "effect"
import { Actor, Timer, Call, Method } from "shem"
import { host } from "./shem-cloudflare.js"
const G = globalThis
G.__received ??= new Set()
G.__errors ??= []
const error = console.error
console.error = (...a) => { const m = a.map(String).join(" "); if (m.includes("drop307f")) G.__errors.push(m.slice(0, 300)); error(...a) }
const Src = Actor.define("drop307fsrc", { methods: { feed: { argument: Schema.Number, emits: Schema.Number, result: Schema.Number } } })
const src = Actor.implement(Src)({
  methods: { feed: ({ argument, emit, succeed }) => [...Array.from({ length: argument }, (_, i) => emit(i + 1)), succeed(argument)] }
})
const Par = Actor.define("drop307fpar", { methods: { go: {}, report: { result: Schema.Array(Schema.String) } } })
const par = Actor.implement(Par)({
  state: Schema.Array(Schema.String),
  calls: { w: Call.one(Src.methods.feed) },
  on: { start: () => ({ state: [] }),
    emitted: { w: ({ state, element }) => ({ state: [...state, "yielded " + element] }) },
    response: { w: ({ state, response }) => ({ state: [...state, "done " + (Exit.isSuccess(response) ? response.value : "not ok")] }) }
  },
  methods: { go: ({ request }) => [request.w(2, Actor.idFor(Src)())], report: ({ state, succeed }) => [succeed(state)] }
})
const Sink = Actor.define("drop307fsink", { methods: { take: { receives: Schema.Number, result: Schema.Number } } })
const sink = Actor.implement(Sink)({
  methods: { take: Method.implement(Sink.methods.take)({ on: { received: ({ element, succeed }) => { G.__received.add(element); return [succeed(element)] } } }) }
})
const Snd = Actor.define("drop307fsnd", { methods: { go: {}, report: { result: Schema.Array(Schema.String) } } })
const snd = Actor.implement(Snd)({
  state: Schema.Array(Schema.String),
  calls: { s: Call.one(Sink.methods.take), t: Call.one(Timer.Sleep) },
  on: { start: () => ({ state: [] }),
    response: {
      t: ({ calls, send }) => calls.s ? [send(calls.s, 1), send(calls.s, 2)] : [],
      s: ({ state, response }) => ({ state: [...state, "done " + (Exit.isSuccess(response) ? response.value : "not ok")] })
    }
  },
  methods: { go: ({ request }) => [request.s(undefined, Actor.idFor(Sink)()), request.t({ millis: 0 })], report: ({ state, succeed }) => [succeed(state)] }
})
const hosted = host({ actors: [src, par, sink, snd] })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// (the hold: which element to hold, and whether to evict its receiver first)
G.__hold ??= { direction: "", evict: false, held: false, endSeen: false, released: false, evicted: false }
const H = () => G.__hold
const late = (to, wire) => wire.t === "element" && wire.value === 2 && (
  H().direction === "yield to a parent" ? wire.toCaller && to.kind === "actor"
    : H().direction === "send to a request" ? !wire.toCaller && to.kind === "actor"
      : wire.toCaller && to.kind === "client")
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(state, env); this.__state = state; this.__env = env }
  async fetch(request) {
    const path = new URL(request.url).pathname
    if (path === "/__dump") { const m = await this.__state.storage.list({ prefix: "" }); return new Response(JSON.stringify([...m])) }
    if (path === "/__evict") { this.__state.abort("evicted by the test"); return new Response("evicted") }
    return super.fetch(request)
  }
  async evict(to) {
    if (!H().evict || to.kind !== "actor") return
    try { await this.__env.SHEM.get(this.__env.SHEM.idFromName(to.actor + "/" + to.key)).fetch("https://shem/__evict", { method: "POST", body: "{}" }) } catch {}
    H().evicted = true
  }
  async send(to, wire, seq) {
    const h = H()
    if (!h.held && late(to, wire)) {
      h.held = true
      // (sent to a request: its callee's end leaves another object, so this one waits for it, then sends the element)
      if (h.direction === "send to a request") {
        for (let t = 0; t < 5000 && !h.endSeen; t += 10) await sleep(10)
        // (released after the end only if the end came: one let go without it is the control's failure)
        h.released = h.endSeen
        await this.evict(to)
        return super.send(to, wire, seq)
      }
      // (yielded: the end follows from this object, after it)
      this.__heldHere = { to, wire, seq }
      return
    }
    await super.send(to, wire, seq)
    if (wire.t === "end" && wire.toCaller && h.held && !h.endSeen) {
      h.endSeen = true
      const kept = this.__heldHere
      if (kept && kept.wire.handle === wire.handle) {
        this.__heldHere = undefined
        h.released = true
        await this.evict(kept.to)
        await super.send(kept.to, kept.wire, kept.seq)
      }
    }
  }
}
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    if (url.pathname === "/__setup") { const b = await request.json(); G.__hold = { direction: b.direction, evict: b.evict, held: false, endSeen: false, released: false, evicted: false }; G.__received.clear(); G.__errors.length = 0; return new Response("set") }
    if (url.pathname === "/__state") return new Response(JSON.stringify({ hold: G.__hold, received: [...G.__received], errors: G.__errors }))
    if (url.pathname === "/__dump") return env.SHEM.get(env.SHEM.idFromName(url.searchParams.get("name"))).fetch("https://shem/__dump", { method: "POST", body: "{}" })
    return hosted.worker.fetch(request, env)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-drop307-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})

const DIRECTIONS = ["yield to a parent", "yield to a call", "send to a request"]
const RESTARTS = ["no eviction", "receiver evicted between the end and the element"]
const rows = DIRECTIONS.flatMap((direction) => RESTARTS.filter((r) => direction !== "yield to a call" || r === "no eviction").map((restart) => ({ direction, restart })))
const seen = new Map([...DIRECTIONS, ...RESTARTS].map((s) => [s, 0]))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const U = encodeURIComponent("arg:")

/** What an object's storage still holds of streams that have all ended: should be nothing. */
const leftovers = (name, entries) => {
  const out = []
  const m = new Map(entries)
  for (const k of m.keys()) if (k.startsWith("out:") || k.startsWith("fin:")) out.push(`${name} keeps ${k}`)
  const parts = m.get("hostParts")
  const text = typeof parts === "number" ? Array.from({ length: parts }, (_, i) => m.get(`host#${i}`)).join("") : m.get("host")
  if (typeof text !== "string") return [...out, `the control: ${name} has no stored snapshot (${[...m.keys()].join(", ")})`]
  const snap = JSON.parse(text)
  for (const k of ["outgoing", "incoming"]) if (Object.keys(snap[k]).length > 0) out.push(`${name}'s snapshot keeps ${k}: ${Object.keys(snap[k]).join(", ")}`)
  return out
}

let failed = false
const failures = []
const saved = console.error
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }
})
try {
  console.error = () => {}
  const post = async (path, body = "", ms = 10000) => {
    try { const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) }); return { status: r.status, text: await r.text() } }
    catch (e) { return { status: 0, text: `no answer in ${ms / 1000} s: ${String(e).slice(0, 100)}` } }
  }
  for (const row of rows) {
    seen.set(row.direction, seen.get(row.direction) + 1)
    seen.set(row.restart, seen.get(row.restart) + 1)
    const wrong = []
    const evict = row.restart !== "no eviction"
    await post("/__setup", JSON.stringify({ direction: row.direction, evict }))
    const objects = []
    if (row.direction === "yield to a call") {
      const r = await post(`/drop307fsrc/${U}/feed`, String(2))
      const lines = r.text.split("\n").filter((l) => l !== "")
      if (JSON.stringify(lines) !== JSON.stringify(['{"element":1}', '{"result":2}'])) wrong.push(`the caller heard ${JSON.stringify(lines)}, not [{"element":1}, {"result":2}]`)
      objects.push("drop307fsrc/arg:")
    } else {
      // (a fresh pair per case: Par and Snd keep their reports, so each case reads its own)
      const [p, c] = row.direction === "yield to a parent" ? ["drop307fpar", "drop307fsrc"] : ["drop307fsnd", "drop307fsink"]
      const before = JSON.parse((await post(`/${p}/${U}/report`)).text)
      const go = await post(`/${p}/${U}/go`)
      if (go.status !== 200) wrong.push(`go answered ${go.status} ${go.text.slice(0, 200)}`)
      await sleep(400)
      const report = JSON.parse((await post(`/${p}/${U}/report`)).text).slice(before.length)
      const want = row.direction === "yield to a parent" ? ["yielded 1", "done 2"] : ["done 1"]
      if (JSON.stringify(report) !== JSON.stringify(want)) wrong.push(`the ${p === "drop307fpar" ? "parent" : "sender"} heard ${JSON.stringify(report)}, not ${JSON.stringify(want)}`)
      objects.push(`${p}/arg:`, `${c}/arg:`)
    }
    await sleep(200)
    const state = JSON.parse((await post("/__state")).text)
    if (state.hold.held && !state.hold.released && state.hold.direction === "send to a request" && !state.hold.endSeen) wrong.push("the control: the request's end was not seen in 5 s, so the held element was let go without it")
    if (!state.hold.held || !state.hold.released) wrong.push(`the control: the last element was not held and sent after the end (${JSON.stringify(state.hold)})`)
    if (evict && !state.hold.evicted) wrong.push("the control: the receiver was not evicted")
    if (row.direction === "send to a request" && JSON.stringify(state.received) !== "[1]") wrong.push(`the request's received handler ran for ${JSON.stringify(state.received)}, not [1]`)
    if (state.errors.length > 0) wrong.push(`defects: ${state.errors.join(" | ")}`)
    for (const name of objects) wrong.push(...leftovers(name, JSON.parse((await mf.dispatchFetch(`http://shem/__dump?name=${encodeURIComponent(name)}`, { method: "POST" }).then((r) => r.text())))))
    if (wrong.length > 0) failures.push(`${row.direction} / ${row.restart}:\n    ${wrong.join("\n    ")}`)
  }
} finally {
  console.error = saved
  await mf.dispose()
  rmSync(dir, { recursive: true, force: true })
}
if (failures.length === 0) console.log(`ok - DROP306-CF an element that arrives after its stream's end is dropped on Cloudflare: no handler after done, done once, no defect, nothing stored (every applicable shape: ${rows.length} cases)`)
else { failed = true; console.log(`not ok - DROP306-CF an element after its stream's end is dropped on Cloudflare (${failures.length} of ${rows.length} cases fail)\n  ${failures.join("\n  ")}`) }
console.log(`# coverage drop307 on Cloudflare: ${[...seen].map(([s, n]) => `${JSON.stringify(s)} ${n}`).join(", ")}`)
const missing = [...seen].filter(([, n]) => n === 0)
if (missing.length === 0) console.log(`ok - coverage: drop307 on Cloudflare generated every declared shape (direction ${DIRECTIONS.length}, eviction ${RESTARTS.length})`)
else { failed = true; console.log(`not ok - coverage: never generated ${missing.map(([s]) => s).join(", ")}`) }
process.exit(failed ? 1 : 0)
