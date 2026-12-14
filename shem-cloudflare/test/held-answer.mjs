// A function call's answers to an actor, on Miniflare, when the answer is held or the call runs again (audit 6,
// finding 16). The function object sends each answer by a request the actor holds open while it has no room for its
// own caller's elements (\`fnAnswer\`); a request the runtime drops is sent again, and the call runs on (HA-CF1, which
// passed before too: it settles the audit's question with evidence). Only when its actor cannot be reached for 40 tries
// does the run give up, to run again from the function object's alarm, as a call whose function object is evicted
// mid-stream does (HA-CF2). A call run again need not answer the same (a model's stream does not), so the actor hears
// one run of it, as on memory (ActorHost's run rule, ticket 27): its runs are numbered, and a later run after an
// element ends the actor's request interrupted and is stopped. HA-CF2 fails before: the actor heard the first run's
// elements, then the second's from its start, spliced.
//
// Each check prints \`ok - <name>\` or \`not ok - <name>\`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { dispatch, newPoll, pollWith } from "./long-poll.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Effect, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Method } from "shem"
import { host } from "./shem-cloudflare.js"
import { withLongPoll } from "../test/long-poll-worker.mjs"
const fill = (tag, size) => tag + "x".repeat(Math.max(0, size - tag.length))
const Gen = Fn.define("genha", { argument: { id: Schema.String, count: Schema.Number, size: Schema.Number }, emits: Schema.String, result: Schema.Number })
const runs = (globalThis.__runsHa ??= {})
const gen = Fn.implement(Gen)(({ id, count, size }) => Ch.suspend(() => {
  const run = { done: false, yielded: 0 }
  ;(runs[id] ??= []).push(run)
  return Ch.fromAsyncIterable((async function* () {
    try {
      for (let i = 0; i < count; i++) { await new Promise((r) => setTimeout(r, 20)); run.yielded = i + 1; yield fill("g" + i + ":", size) }
      run.done = true
      return count
    } finally { run.closed = true }
  })(), (e) => e)
}))
const Relay = Actor.define("relayha", { make: { n: Schema.String }, methods: {
  go: { argument: { id: Schema.String, count: Schema.Number, size: Schema.Number }, emits: Schema.String, result: Schema.String } } })
const relay = Actor.implement(Relay)({
  methods: {
    go: Method.implement(Relay.methods.go)({
      calls: { g: Call.one(Gen) },
      on: {
        start: ({ argument, request }) => [request.g(argument)],
        emitted: { g: ({ element, emit }) => [emit(element)] },
        response: { g: ({ response, succeed }) => [succeed(response._tag === "Success" ? "done " + response.value : "ended " + JSON.stringify(response))] }
      }
    })
  }
})
const hosted = host({ actors: [relay], functions: gen })
const counts = (globalThis.__countsHa ??= {})
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) { super(state, env); this.raw = state }
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/evict") { this.raw.abort("evicted"); return new Response("evicted") }
    if (url.pathname === "/stats") return Response.json({ keys: [...(await this.raw.storage.list()).keys()] })
    if (url.pathname === "/deliver") {
      const b = await request.clone().json()
      if (b.hold) { const c = (counts[b.name] ??= { held: 0, failed: 0 }); c.held++; return super.fetch(request).catch((e) => { c.failed++; throw e }) }
    }
    return super.fetch(request)
  }
}
const sha256 = async (text) => Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))), (b) => b.toString(16).padStart(2, "0")).join("")
const named = (env, name) => env.SHEM.get(env.SHEM.idFromName(name))
const to = (env, name, path, body) => named(env, name).fetch("https://shem" + path, { method: "POST", body: JSON.stringify({ name, ...body }) })
// (its looks at an object answered as they change: \`/__poll\`, test/long-poll.mjs)
export default withLongPoll({
  async fetch(request, env) {
    const url = new URL(request.url)
    const q = Object.fromEntries(url.searchParams)
    const body = await request.text()
    const arg = body === "" ? undefined : JSON.parse(body)
    if (url.pathname === "/runs") return Response.json({ runs, counts })
    if (url.pathname === "/call") return to(env, q.name, "/call", { method: q.method, argument: arg, handle: q.handle, numbered: true })
    if (url.pathname === "/reattach") return to(env, q.name, "/reattach", { handle: q.handle })
    if (url.pathname === "/ack") return to(env, q.name, "/ack", { acks: [{ handle: q.handle, n: Number(q.n) }] })
    if (url.pathname === "/fnstats") return to(env, "shem.fn/" + await sha256(q.name), "/stats", {})
    if (url.pathname === "/evictfn") { try { await to(env, "shem.fn/" + await sha256(q.name), "/evict", {}) } catch {} return new Response("evicted") }
    if (url.pathname === "/evict") { try { return await to(env, q.name, "/evict", {}) } catch (e) { return new Response(String(e)) } }
    return new Response("not found", { status: 404 })
  }
})
`
const dir = tempDir(join(tmpdir(), "shem-cf-ha-"))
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
const qs = (o) => new URLSearchParams(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]))).toString()
const post = async (path, query, body) => {
  const r = await dispatch(mf, `http://shem${path}?${qs(query)}`, { method: "POST", body: body === undefined ? "" : JSON.stringify(body), signal: AbortSignal.timeout(60000) })
  return { status: r.status, text: await r.text() }
}
/** A line arriving on any stream the test reads, or one ending: what wakes a wait on what the test holds. */
let arrived = () => {}
let next = new Promise((r) => { arrived = r })
const changed = () => { const was = arrived; next = new Promise((r) => { arrived = r }); was() }
/** Wait until \`f()\` holds, failing with \`what\` after \`ms\`: a look that asks the Worker asks by long poll, answered as
 *  what it asks changes (test/long-poll.mjs); one that asks nothing, its condition on the lines heard, waits for the
 *  next line. */
const until = async (what, f, ms = 30000) => {
  const start = Date.now()
  const heard = newPoll()
  for (;;) {
    const wake = next
    const asked = heard.requests
    const v = await pollWith(heard, f)
    if (v) return v
    const left = start + ms - Date.now()
    if (left < 0) throw new Error(`${what}: not within ${ms / 1000} s`)
    if (heard.requests === asked) await Promise.race([wake, new Promise((r) => setTimeout(r, left).unref())])
  }
}
const listen = async (path, query, body) => {
  const r = await mf.dispatchFetch(`http://shem${path}?${qs(query)}`, { method: "POST", body: body === undefined ? "" : JSON.stringify(body) })
  const lines = []
  let ended = false
  const reading = (async () => {
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
    let rest = ""
    try { for (;;) { const { done, value } = await reader.read(); const parts = (rest + (value ?? "")).split("\n"); rest = done ? "" : parts.pop() ?? ""; for (const l of parts) if (l.trim() !== "") lines.push(JSON.parse(l)); changed(); if (done) break } } catch {}
    ended = true
    changed()
  })()
  return { lines, reading, get ended() { return ended } }
}
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const brief = (l) => "element" in l ? String(l.element).slice(0, 5) + "#" + l.n : JSON.stringify(l)
const info = async () => JSON.parse((await post("/runs", {})).text)
const elements = (lines) => lines.filter((l) => "element" in l)
const saved = console.error
try {
  console.error = () => {}
  await check("HA-CF1 a function's answer its actor holds open while it has no room for its caller's elements, the actor evicted while it holds it: the answer is sent again, held again, and taken once there is room; the call runs once, and its caller hears every element once", async () => {
    const id = "held", name = "relayha/arg:" + JSON.stringify({ n: id })
    const g = await listen("/call", { name, method: "go", handle: "ext-h1" }, { id, count: 10, size: 1_000_000 })
    // (7 elements of 1,000,002 characters kept for the caller; the eighth's answer held open by the actor)
    await until("7 elements", () => elements(g.lines).length >= 7)
    await until("the eighth answer held", async () => (await info()).counts[name]?.held >= 8)
    const held = (await info()).counts[name].held
    await post("/evict", { name })
    await g.reading
    await until("the answer sent again", async () => (await info()).counts[name].held > held)
    const back = await listen("/reattach", { name, handle: "ext-h1" })
    await until("the elements kept, given again", () => back.lines.some((l) => l.n === 6))
    assert.equal((await post("/ack", { name, handle: "ext-h1", n: 7 })).status, 200)
    await until("the end", () => back.lines.some((l) => l._tag !== undefined), 60000)
    assert.deepEqual(back.lines.at(-1), { _tag: "Success", value: "done 10", n: 10 })
    assert.deepEqual(elements(back.lines).map((l) => [l.n, l.element.slice(0, 3)]), Array.from({ length: 10 }, (_, i) => [i, `g${i}:`.slice(0, 3)]))
    assert.equal((await info()).runs[id].length, 1, `the call ran ${(await info()).runs[id].length} times`)
  })
  await check("HA-CF2 an actor's streaming function call run again after its function object is evicted mid-stream (its watchdog alarm): the actor hears one run, its request ending interrupted once the later run answers, and the later run is stopped, as on memory; never the two runs spliced", async () => {
    const id = "splice", name = "relayha/arg:" + JSON.stringify({ n: id })
    const g = await listen("/call", { name, method: "go", handle: "ext-h2" }, { id, count: 40, size: 10 })
    await until("5 elements", () => elements(g.lines).length >= 5)
    await post("/evictfn", { name })
    await until("the end", () => g.lines.some((l) => l._tag !== undefined), 60000)
    const heard = elements(g.lines).map((l) => l.element)
    console.log(`  (the caller heard ${heard.join(" ")}, then ${JSON.stringify(g.lines.at(-1)).slice(0, 60)})`)
    assert.deepEqual(heard, heard.map((_, i) => ("g" + i + ":").padEnd(10, "x")), "the actor heard two runs spliced")
    assert.match(g.lines.at(-1).value, /^ended .*Interrupt/, "the request did not end interrupted")
    const runs = (await info()).runs[id]
    assert.equal(runs.length, 2, JSON.stringify(runs))
    await until("the later run stopped", async () => (await info()).runs[id][1].closed === true)
    assert.equal((await info()).runs[id][1].done, false, "the later run went on to its end")
    await until("the call forgotten", async () => !JSON.parse((await post("/fnstats", { name })).text).keys.some((k) => k.startsWith("fcall:") || k.startsWith("frun:")))
  })
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
