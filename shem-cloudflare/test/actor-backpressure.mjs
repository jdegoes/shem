// An actor's caller over HTTP whose acknowledgements lag gets backpressure, on Miniflare, as a stream on memory waits
// for its consumer, never dropped: a turn that would keep more for it than 10,000 elements or 8,000,000 characters
// waits, before it is applied, until the caller acknowledges what it has had (its object asks it to, `{"ack": true}`),
// so a caller cut off later and reconnecting is given every element it missed, in order, and is never interrupted.
// (Before, audit 5, finding 6: such a turn let the caller go even while it was attached; what was kept for it was
// deleted, and the caller, reconnecting, missed elements and heard interruption.)
//
// The caller is the Worker's own port, through Http.handler's route for a method that receives (NDJSON in, NDJSON
// out). Its object refuses acknowledgements for the first seconds of the call (500), and cuts its first answer off once,
// so the caller reconnects (`/reattach`) after the object has kept elements it had not acknowledged. AB-CF1 and AB-CF3
// fail before the fix; AB-CF2 guards the fix's own ask (without it, a turn waiting for room for fewer elements than
// the Worker acknowledges at a time would wait forever).
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Schema } from "effect"
import { Actor, Call, Method, Timer } from "shem"
import { host } from "./shem-cloudflare.js"
// (one element per element it receives, of the size it names, until one tagged "stop": then how many it answered)
// (\`ticks\`: \`count\` elements of \`size\` characters, one per timer of 0 ms: each turn its own, from the object's alarm)
const Echo = Actor.define("echoab", { make: { n: Schema.String }, methods: {
  echo: { receives: Schema.Struct({ tag: Schema.String, size: Schema.Number }), emits: Schema.String, result: Schema.Number },
  ticks: { argument: { count: Schema.Number, size: Schema.Number }, emits: Schema.String, result: Schema.Number } } })
const fill = (tag, size) => tag + "x".repeat(Math.max(0, size - tag.length))
const echo = Actor.implement(Echo)({
  methods: {
    echo: Method.implement(Echo.methods.echo)({
      state: Schema.Number,
      on: {
        start: () => ({ state: 0 }),
        received: ({ state, element, emit, succeed }) => element.tag === "stop" ? [succeed(state)] : { state: state + 1, do: [emit(fill(element.tag, element.size))] }
      }
    }),
    ticks: Method.implement(Echo.methods.ticks)({
      state: Schema.Struct({ i: Schema.Number, count: Schema.Number, size: Schema.Number }),
      calls: { timer: Call.one(Timer.Sleep) },
      on: {
        start: ({ argument, request }) => ({ state: { i: 0, ...argument }, do: [request.timer({ millis: 0 })] }),
        response: { timer: ({ state, emit, request, succeed }) => state.i + 1 >= state.count
          ? [emit(fill("t" + state.i + ":", state.size)), succeed(state.count)]
          : { state: { ...state, i: state.i + 1 }, do: [emit(fill("t" + state.i + ":", state.size)), request.timer({ millis: 0 })] } }
      }
    })
  }
})
const hosted = host({ actors: [echo] })
// (\`acksFor\`: how long after a call opens its object refuses acknowledgements; \`cutAfter\`: after how many lines its
// first answer is cut off, the object's turns going on, unread; \`peak\`: the most elements its object has kept, counted
// at every write and deletion of its storage, so a turn from its alarm or its outbox counts as one from a request does)
const plan = (globalThis.__planAb ??= { acksFor: 0, acksUntil: 0, cutAfter: 0, cuts: 0, peak: 0, refusedAcks: 0, asked: 0 })
// (the elements kept, \`cout:<handle>:<n>\` without their parts, as the storage holds them after each write)
const counted = (storage, kept) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put") return async (a, ...r) => {
    const out = await v.call(t, a, ...r)
    for (const key of typeof a === "string" ? [a] : Object.keys(a)) if (key.startsWith("cout:")) kept.add(key)
    plan.peak = Math.max(plan.peak, kept.size)
    return out
  }
  if (k === "delete") return async (a, ...r) => {
    const out = await v.call(t, a, ...r)
    for (const key of Array.isArray(a) ? a : [a]) kept.delete(key)
    return out
  }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(counted(txn, kept)), ...r)
  return v.bind(t)
} })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) {
    const kept = new Set()
    super(new Proxy(state, { get: (t, k) => k === "storage" ? counted(t.storage, kept) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env)
    this.raw = state
  }
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/ack" && Date.now() < plan.acksUntil) { plan.refusedAcks++; return new Response("busy", { status: 500 }) }
    if (url.pathname === "/call") {
      plan.acksUntil = Date.now() + plan.acksFor
      const r = await super.fetch(request)
      const cut = plan.cutAfter
      if (cut === 0 || plan.cuts > 0) return r
      plan.cuts++
      // (its first \`cut\` lines passed on, then the answer fails, as a connection lost; what the object sends after is
      // not read, nor cancelled: its turns go on, and its caller reconnects)
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
      let lines = 0, rest = ""
      return new Response(new ReadableStream({
        pull: async (c) => {
          if (lines >= cut) { c.error(new Error("cut off")); return }
          const { done, value } = await reader.read()
          if (done) { c.close(); return }
          const parts = (rest + value).split("\\n")
          rest = parts.pop() ?? ""
          for (const l of parts) { if (lines < cut) { c.enqueue(new TextEncoder().encode(l + "\\n")); lines++; if (l.includes('"ack":true')) plan.asked++ } }
        }
      }), { headers: r.headers })
    }
    if (url.pathname === "/reattach") {
      const r = await super.fetch(request)
      const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
      return new Response(new ReadableStream({
        pull: async (c) => {
          const { done, value } = await reader.read()
          if (done) { c.close(); return }
          if (value.includes('"ack":true')) plan.asked++
          c.enqueue(new TextEncoder().encode(value))
        }
      }), { headers: r.headers })
    }
    return super.fetch(request)
  }
}
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname === "/plan") { const p = await request.json(); Object.assign(plan, p); return Response.json(plan) }
    return hosted.worker.fetch(request, env, ctx)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-ab-"))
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
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
// (the whole answer within `ms`: a caller that never hears its end fails the check, rather than hang it)
const post = async (path, body, ms = 90_000) => {
  let timer
  const late = new Promise((r) => { timer = setTimeout(() => r({ status: 0, text: `no whole answer in ${ms / 1000} s` }), ms) })
  const answer = (async () => {
    try {
      const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) })
      return { status: r.status, text: await r.text() }
    } catch (e) { return { status: 0, text: `no answer in ${ms / 1000} s: ${e?.message ?? e}` } }
  })()
  try { return await Promise.race([answer, late]) } finally { clearTimeout(timer) }
}
const plan = async (p) => JSON.parse((await post("/plan", JSON.stringify(p))).text)
const saved = console.error
try {
  console.error = () => {}
  await check("AB-CF1 an actor's attached caller whose acknowledgements lag (refused for 3 s) is given backpressure, not let go: its object keeps at most 8,000,000 characters for it, and the caller, cut off after 85 elements and reconnecting, hears all 100 elements of 100,000 characters, each once, in order, then the end", async () => {
    const made = await post("/echoab", JSON.stringify({ n: "lag" }))
    assert.equal(made.status, 200, made.text)
    const key = encodeURIComponent(JSON.parse(made.text).key)
    await plan({ acksFor: 3000, cutAfter: 85, cuts: 0, peak: 0, refusedAcks: 0, asked: 0 })
    const count = 100, size = 100_000
    const lines = [...Array.from({ length: count }, (_, i) => JSON.stringify({ element: { tag: `e${i}:`, size } })), JSON.stringify({ element: { tag: "stop", size: 0 } })]
    const got = await post(`/echoab/${key}/echo`, lines.join("\n") + "\n")
    const after = await plan({})
    console.log(`  (the object kept at most ${after.peak} element(s); ${after.refusedAcks} acknowledgement(s) refused; asked to acknowledge ${after.asked} time(s))`)
    assert.equal(got.status, 200, got.text.slice(-300))
    const answered = got.text.trim().split("\n").map((l) => JSON.parse(l))
    assert.deepEqual(answered.at(-1), { result: count }, `the caller did not hear the end: ${JSON.stringify(answered.at(-1))}`)
    assert.equal(answered.length, count + 1, `the caller heard ${answered.length - 1} element(s), not ${count}`)
    answered.slice(0, count).forEach((l, i) => assert.equal(l.element.slice(0, `e${i}:`.length + 1), `e${i}:x`, `element ${i} out of order`))
    assert.ok(after.refusedAcks > 0, "no acknowledgement was refused: the check did not lag")
    assert.equal(after.cuts, 1, "the caller's answer was never cut off")
    // (an element of 100,000 characters is 100,002 of JSON: 79 of them fit in 8,000,000, 80 do not)
    assert.ok(after.peak <= 79, `the object kept ${after.peak} elements of 100,002 characters`)
  })
  await check("AB-CF2 a turn waiting for room for fewer elements than the caller acknowledges at a time (two of 300,000 characters kept, then one of 7,800,000): its object asks the caller to acknowledge, and the turn goes on", async () => {
    const made = await post("/echoab", JSON.stringify({ n: "ask" }))
    const key = encodeURIComponent(JSON.parse(made.text).key)
    await plan({ acksFor: 0, cutAfter: 0, cuts: 0, peak: 0, refusedAcks: 0, asked: 0 })
    const sizes = [300_000, 300_000, 7_800_000, 10]
    const lines = [...sizes.map((size, i) => JSON.stringify({ element: { tag: `a${i}:`, size } })), JSON.stringify({ element: { tag: "stop", size: 0 } })]
    const got = await post(`/echoab/${key}/echo`, lines.join("\n") + "\n", 30_000)
    assert.equal(got.status, 200, got.text.slice(-300))
    const answered = got.text.trim().split("\n").map((l) => JSON.parse(l))
    assert.deepEqual(answered.at(-1), { result: sizes.length }, `the caller did not hear the end: ${got.text.slice(-200)}`)
    assert.deepEqual(answered.slice(0, -1).map((l) => [l.element.slice(0, 3), l.element.length]), sizes.map((size, i) => [`a${i}:`, size]))
  })
  await check("AB-CF3 an actor streaming from its own timers (each turn from its object's alarm), its caller's acknowledgements refused for 3 s and its answer cut off after 85 elements: its object keeps at most 8,000,000 characters for it, the timer's turn without room is held and sent again once there is room, and the caller hears all 100 elements, each once, in order, then the end", async () => {
    const made = await post("/echoab", JSON.stringify({ n: "ticks" }))
    const key = encodeURIComponent(JSON.parse(made.text).key)
    await plan({ acksFor: 3000, cutAfter: 85, cuts: 0, peak: 0, refusedAcks: 0, asked: 0 })
    const count = 100, size = 100_000
    const got = await post(`/echoab/${key}/ticks`, JSON.stringify({ count, size }))
    const after = await plan({})
    assert.equal(got.status, 200, got.text.slice(-300))
    const answered = got.text.trim().split("\n").map((l) => JSON.parse(l))
    assert.deepEqual(answered.at(-1), { result: count }, `the caller did not hear the end: ${JSON.stringify(answered.at(-1))}`)
    assert.equal(answered.length, count + 1, `the caller heard ${answered.length - 1} element(s), not ${count}`)
    answered.slice(0, count).forEach((l, i) => assert.equal(l.element.slice(0, `t${i}:`.length + 1), `t${i}:x`, `element ${i} out of order`))
    assert.ok(after.refusedAcks > 0 && after.cuts === 1, JSON.stringify(after))
    console.log(`  (the object kept at most ${after.peak} element(s); ${after.refusedAcks} acknowledgement(s) refused)`)
    // (79 elements of 100,002 characters fit in 8,000,000, 80 do not)
    assert.ok(after.peak <= 79, `the object kept ${after.peak} elements of 100,002 characters`)
  })
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
