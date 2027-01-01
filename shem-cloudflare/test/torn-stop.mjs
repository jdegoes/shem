// A caller that hears interruption because the run it heard from was lost and the call ran again stops the call, on
// Miniflare without the request-signal compatibility flag (so the object hears no abort of the caller's request), even
// while the object refuses the stop: the Worker sends it again until the object takes it, and the object, where the
// storage refuses to forget the call, keeps the stop (`cstop:`) and forgets the call instead of running it again. The
// later run stops, and no further run begins after an eviction. (Before, audit 5, finding 7: the Worker gave up after 5
// tries, about 1.5 s, and a stop the object took but could not store was dropped: the later run went on unheard, or
// the watchdog alarm ran the call a third time.)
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
import { Effect, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Method, ShemProvider, Timer } from "shem"
import { host } from "./shem-cloudflare.js"
// (an actor's endless stream, one element a turn, each after a timer of 0 ms; how many turns all have taken, counted)
const Ticker = Actor.define("tickerts", { make: { n: Schema.String }, methods: {
  ticks: { emits: Schema.Number, result: Schema.Number } } })
const ticker = Actor.implement(Ticker)({
  methods: {
    ticks: Method.implement(Ticker.methods.ticks)({
      state: Schema.Number,
      calls: { timer: Call.one(Timer.Sleep) },
      on: {
        start: ({ request }) => ({ state: 0, do: [request.timer({ millis: 0 })] }),
        response: { timer: ({ state, emit, request }) => { (globalThis.__ticksTs ??= { count: 0 }).count++; return { state: state + 1, do: [emit(state + 1), request.timer({ millis: 0 })] } } }
      }
    })
  }
})
// (a function that calls the stream of ticker \`n\` for \`ms\`, then stops it: its caller interrupts it)
const Drive = Fn.define("drivets", { argument: { n: Schema.String, ms: Schema.Number }, result: Schema.String })
const drive = Fn.implement(Drive)(({ n, ms }) => Effect.as(Effect.exit(Effect.timeout(Ch.runDrain(Actor.client(Ticker)({ n }).ticks()), ms)), "stopped")).pipe(Layer.provide(ShemProvider.remote({ actors: [Ticker] })))
// (\`count\` elements, a pause of 2 ms before each, then its end; each run recorded: how many it has yielded, and whether
// it reached its end)
const Many = Fn.define("manyts", { argument: { id: Schema.String, count: Schema.Number }, emits: Schema.String, result: Schema.Number })
const many = Fn.implement(Many)(({ id, count }) => Ch.suspend(() => {
  const run = { id, done: false, yielded: 0 }
  ;(globalThis.__runsTs ??= []).push(run)
  return Ch.fromAsyncIterable((async function* () {
    for (let i = 0; i < count; i++) { await new Promise((r) => setTimeout(r, 2)); run.yielded = i + 1; yield String(i).padStart(8, "0") }
    run.done = true
    return count
  })(), (e) => e)
}))
const hosted = host({ actors: [ticker], functions: Layer.mergeAll(many, drive) })
const objects = (globalThis.__objectsTs ??= new Map())
const actors = (globalThis.__actorsTs ??= new Map())
// (until when the object refuses a stop sent by \`/fn\` or \`/interrupt\` (500), the storage refuses to forget a call (any
// write deleting a call's \`fcall:\` key), and refuses an actor's turns (any write of its snapshot); how many of each it
// refused)
const plan = (globalThis.__planTs ??= { stopsUntil: 0, forgetUntil: 0, turnsUntil: 0, stops: 0, forgets: 0, turns: 0 })
const guarded = (storage) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put") return (a, ...r) => {
    if (Date.now() < plan.turnsUntil && typeof a === "object" && a !== null && "hostParts" in a) { plan.turns++; throw new Error("the storage is busy (planned)") }
    return v.call(t, a, ...r)
  }
  if (k === "delete") return (a, ...r) => {
    const keys = Array.isArray(a) ? a : [a]
    if (Date.now() < plan.forgetUntil && keys.some((x) => x.startsWith("fcall:"))) { plan.forgets++; throw new Error("the storage is busy (planned)") }
    return v.call(t, a, ...r)
  }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(guarded(txn)), ...r)
  return v.bind(t)
} })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) {
    super(new Proxy(state, { get: (t, k) => k === "storage" ? guarded(t.storage) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env)
    this.raw = state
  }
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/evict") { this.raw.abort("evicted"); return new Response("evicted") }
    if (url.pathname === "/keys") return Response.json([...(await this.raw.storage.list()).keys()])
    if (url.pathname === "/fncall") { const w = (await request.clone().json()).wire; objects.set(w.argument.id, this.raw.id.toString()) }
    // (a ticker's object, by the \`n\` its name holds, for its keys)
    if (url.pathname === "/call" || url.pathname === "/deliver") { const name = (await request.clone().json()).name; if (typeof name === "string" && name.startsWith("tickerts/")) actors.set(JSON.parse(name.slice(name.indexOf("{"))).n, this.raw.id.toString()) }
    if (url.pathname === "/fn" && Date.now() < plan.stopsUntil && (await request.clone().json()).wire?.t === "end") { plan.stops++; return new Response("busy", { status: 500 }) }
    if (url.pathname === "/interrupt" && Date.now() < plan.stopsUntil) { plan.stops++; return new Response("busy", { status: 500 }) }
    return super.fetch(request)
  }
}
const toObject = (env, id, path) => env.SHEM.get(env.SHEM.idFromString(objects.get(id))).fetch("https://shem" + path, { method: "POST", body: "{}" })
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname === "/runs") return new Response(JSON.stringify(globalThis.__runsTs ?? []))
    if (url.pathname === "/ticks") return Response.json(globalThis.__ticksTs ?? {})
    if (url.pathname === "/plan") {
      const p = await request.json()
      if (p.stopsFor !== undefined) plan.stopsUntil = Date.now() + p.stopsFor
      if (p.forgetFor !== undefined) plan.forgetUntil = Date.now() + p.forgetFor
      if (p.turnsFor !== undefined) plan.turnsUntil = Date.now() + p.turnsFor
      return Response.json(plan)
    }
    if (url.pathname.startsWith("/evictfn/")) { try { await toObject(env, url.pathname.slice("/evictfn/".length), "/evict") } catch {} return new Response("evicted") }
    if (url.pathname.startsWith("/fnkeys/")) return toObject(env, url.pathname.slice("/fnkeys/".length), "/keys")
    if (url.pathname.startsWith("/actorkeys/")) { const id = actors.get(url.pathname.slice("/actorkeys/".length)); return id === undefined ? Response.json(null) : env.SHEM.get(env.SHEM.idFromString(id)).fetch("https://shem/keys", { method: "POST", body: "{}" }) }
    return hosted.worker.fetch(request, env, ctx)
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-ts-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: process.env.SHEM_CF_SRC ?? new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
// (no "enable_request_signal": the object hears no abort of a request, so only the stop the Worker sends stops the call)
const mf = new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat"],
  durableObjects: { SHEM: "ShemActor" }
})
let failed = false
const report = (name, e) => {
  if (e === undefined) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const post = async (path, body = "", ms = 10000) => {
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
/** A streamed call: `heard`, settled once the caller has read its first element (the run it hears from has begun and
 *  reached it), and `answer`, the whole answer as `post` gives it. A check that tears a caller waits on `heard`, not a
 *  time: evicted before it heard anything, a caller is not torn, and hears the run again to its end (ticket 542, where
 *  a fixed 400 ms was not enough under load and the caller, hearing all 20,000 elements again, had no answer in 60 s). */
const streamed = (path, body = "", ms = 10000) => {
  let heardIt
  const heard = new Promise((r) => { heardIt = r })
  let timer
  const late = new Promise((r) => { timer = setTimeout(() => r({ status: 0, text: `no whole answer in ${ms / 1000} s` }), ms) })
  const reading = (async () => {
    let text = ""
    try {
      const r = await mf.dispatchFetch(`http://shem${path}`, { method: "POST", body, signal: AbortSignal.timeout(ms) })
      const reader = r.body.getReader(), decoder = new TextDecoder()
      for (;;) {
        const { value, done } = await reader.read()
        if (done) break
        text += decoder.decode(value, { stream: true })
        if (text.includes('{"element"')) heardIt()
      }
      return { status: r.status, text }
    } catch (e) { return { status: 0, text: `no answer in ${ms / 1000} s: ${e?.message ?? e} (heard: ${text.slice(0, 200)})` } }
    finally { heardIt() }
  })()
  const answer = (async () => { try { return await Promise.race([reading, late]) } finally { clearTimeout(timer) } })()
  return { heard, answer }
}
const runs = async (id) => JSON.parse((await post("/runs")).text).filter((r) => r.id === id)
const plan = async (p) => JSON.parse((await post("/plan", JSON.stringify(p))).text)
const fnKeys = async (id) => JSON.parse((await post(`/fnkeys/${id}`)).text)
const actorKeys = async (n) => JSON.parse((await post(`/actorkeys/${n}`)).text)
const saved = console.error
try {
  console.error = () => {}
  const name = "TS-CF1 a caller torn (the run it heard from lost to an eviction, the call run again) whose stops the object refuses for 4 s, without the request-signal flag: the Worker sends the stop until it is taken, the later run stops, the call is forgotten, and evicted again, no further run begins"
  try {
    const { heard, answer } = streamed("/fn/manyts", JSON.stringify({ id: "torn", count: 20000 }), 60000)
    await heard
    await plan({ stopsFor: 4000 })
    assert.equal((await post("/evictfn/torn")).text, "evicted")
    const got = await answer
    assert.match(got.text, /\{"interrupted":true\}\n$/)
    // (the stops refused for 4 s: past them, the Worker's stop, sent again backing off, is taken, and the run stops)
    await sleep(9000)
    const seen = await runs("torn")
    assert.equal(seen.length, 2, JSON.stringify(seen))
    await sleep(1000)
    const later = await runs("torn")
    assert.ok(!later[1].done && later[1].yielded === seen[1].yielded, `the later run went on after its caller heard interruption: ${JSON.stringify(seen)} then ${JSON.stringify(later)}`)
    const p = await plan({})
    assert.ok(p.stops >= 1, `no stop was refused: ${JSON.stringify(p)}`)
    assert.ok(p.stops >= 6, `the Worker sent the stop only ${p.stops} time(s) while refused: the check did not outlast its old 5 tries`)
    assert.deepEqual((await fnKeys("torn")).filter((k) => k.startsWith("fcall:") || k.startsWith("cstop:")), [], "the call is still kept")
    assert.equal((await post("/evictfn/torn")).text, "evicted")
    // (the watchdog alarm would run a call still kept 10 s on)
    await sleep(12000)
    const after = await runs("torn")
    assert.equal(after.length, 2, `a further run began: ${JSON.stringify(after)}`)
    report(name)
  } catch (e) { report(name, e) }
  const kept = "TS-CF2 a caller torn whose stop the object takes but cannot store (the storage refuses to forget the call for 4 s), its object then evicted: the stop is kept (cstop:), the later run stops at once, and no further run begins; the call is forgotten once the storage takes it"
  try {
    const { heard, answer } = streamed("/fn/manyts", JSON.stringify({ id: "kept", count: 20000 }), 60000)
    await heard
    await plan({ forgetFor: 4000 })
    const before = (await plan({})).forgets
    assert.equal((await post("/evictfn/kept")).text, "evicted")
    const got = await answer
    assert.match(got.text, /\{"interrupted":true\}\n$/)
    await sleep(500)
    const seen = await runs("kept")
    assert.equal(seen.length, 2, JSON.stringify(seen))
    await sleep(500)
    const later = await runs("kept")
    assert.ok(!later[1].done && later[1].yielded === seen[1].yielded, `the later run went on after its caller heard interruption: ${JSON.stringify(seen)} then ${JSON.stringify(later)}`)
    assert.ok((await plan({})).forgets > before, "the storage refused no forgetting")
    const keys = await fnKeys("kept")
    console.log(`  (kept before the eviction: ${keys.filter((k) => /^(fcall|cstop):/.test(k)).join(", ")})`)
    // (evicted while the stop is still to be applied: what this object held in memory is lost)
    assert.equal((await post("/evictfn/kept")).text, "evicted")
    // (the watchdog alarm would run a call still kept 10 s on; the stop kept forgets it instead, once the storage takes it)
    await sleep(14000)
    assert.equal((await runs("kept")).length, 2, `a further run began: ${JSON.stringify(await runs("kept"))}`)
    assert.deepEqual((await fnKeys("kept")).filter((k) => k.startsWith("fcall:") || k.startsWith("cstop:")), [], "the call is still kept")
    report(kept)
  } catch (e) { report(kept, e) }
  const ticks = async () => (JSON.parse((await post("/ticks")).text).count ?? 0)
  /** Whether the actors' streams have stopped: no turn taken over `ms`. */
  const still = async (ms = 1500) => { const a = await ticks(); await sleep(ms); const b = await ticks(); return { stopped: a === b, a, b } }
  const actorStop = "TS-CF3 a function calling an actor's stream interrupts it (its caller's timeout) while the actor's object refuses the interruption for 4 s, without the request-signal flag: it is sent again until taken, and the actor's stream stops"
  try {
    await plan({ stopsFor: 0, forgetFor: 0 })
    const before = (await plan({})).stops
    await plan({ stopsFor: 4500 })
    const got = await post("/fn/drivets", JSON.stringify({ n: "refused", ms: 500 }), 30000)
    assert.equal(got.text, '"stopped"')
    assert.ok((await plan({})).stops > before, `no interruption was refused: ${JSON.stringify(await plan({}))}, ${await ticks()} turns`)
    await sleep(9000)
    const s = await still()
    assert.ok(s.stopped, `the actor's stream went on after its caller interrupted it: ${s.a} then ${s.b} turns`)
    report(actorStop)
  } catch (e) { report(actorStop, e) }
  const actorKept = "TS-CF4 an actor's interruption whose turn the storage refuses (every write of its snapshot refused for 3 s): the stop is kept (cstop:) and applied from the actor's alarm once the storage takes it, then no longer kept, and the actor's stream stops"
  try {
    const got = (async () => {
      // (the turns refused from 400 ms in, as the function's timeout, 600 ms in, interrupts the stream)
      await sleep(400)
      await plan({ turnsFor: 3000 })
    })()
    const r = await post("/fn/drivets", JSON.stringify({ n: "turns", ms: 600 }), 30000)
    await got
    assert.equal(r.text, '"stopped"')
    // (the stop kept while the storage refuses the turn: looked for until the refusals end)
    const stops = (keys) => (keys ?? []).filter((k) => k.startsWith("cstop:"))
    let kept = []
    while (kept.length === 0 && Date.now() < (await plan({})).turnsUntil) { kept = stops(await actorKeys("turns")); if (kept.length === 0) await sleep(50) }
    assert.ok(kept.length > 0, `no stop was kept while the turns were refused: ${JSON.stringify(await actorKeys("turns"))}`)
    assert.ok((await plan({})).turns >= 1, "no turn was refused")
    await sleep(9000)
    const s = await still(2000)
    assert.ok(s.stopped, `the actor's stream went on after its caller interrupted it: ${s.a} then ${s.b} turns`)
    // (and the stop, applied, is no longer kept)
    assert.deepEqual(stops(await actorKeys("turns")), [], "the stop applied is still kept")
    report(actorKept)
  } catch (e) { report(actorKept, e) }
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
