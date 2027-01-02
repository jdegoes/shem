// What an actor's object keeps for a streaming caller over HTTP is bounded, on Miniflare, as a function call's run is:
// at most 10,000 elements and 8,000,000 characters of their JSON (one element alone however long). A turn that would
// keep more waits for room, before it is applied, as a run waits: its sender (here, a feed) waits until the caller
// acknowledge what it has had, and the caller, attached, is asked to (`{"ack": true}`). A caller cut off is taken as gone
// once its liveness lease has gone unrenewed 10 s, as on Effect Cluster (these calls go straight to the object with no
// lease, so from when the object first found the caller cut off, by the clock): the object marks when, in storage, so an
// eviction does not restart it, and its alarm looks while elements are kept, so an invocation gone quiet is fenced as
// well; a turn waiting for room for a caller cut off goes on once its call is fenced (interrupted, what was kept for its
// caller deleted). What was kept for a caller let go goes in batches of at most 128 keys, each its own write, so a
// refused write repeats one batch, not all. A
// caller reconnecting (`/reattach`) is attached in the same step that reads what is kept for it, so an element answered
// meanwhile is not lost.
//
// (Before: an actor kept every element for a caller cut off, without bound; the 15 minutes were counted in memory from
// the first element after a load, so each eviction restarted them; they were checked only by a turn that answered
// another element, so a quiet invocation kept its elements for ever; letting go deleted every element in one write,
// which a storage refusing large writes refused for ever, and the turn with it; and a reattach registered its caller
// after reading what was kept, so an element answered between was dropped, and the caller heard interruption. Then a
// turn that would keep more let its caller go, attached or not, audit 5, finding 6: see test/actor-backpressure.mjs.)
//
// (Then a caller cut off was let go after 15 minutes away, whatever its liveness, where Cluster fences a call 10 s after
// its caller's lease lapses: ASB-CF3, CF4 and CF7 now check the lease's rule; test/leases.mjs checks leases renewed.)
//
// The calls go straight to the actor's object (`/call`, `/feed`, `/reattach`), as the Worker's port makes them, so each
// check controls when its caller is attached, cut off and back. The clock is moved on (`/skew`) past the lease's 10 s,
// and the object's alarm run by the test (`/alarm`), since Miniflare would run it at the real time.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Miniflare } from "./miniflare-temp.mjs"
import { send } from "./send.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Schema } from "effect"
import { Actor, Method } from "shem"
import { host } from "./shem-cloudflare.js"
// (\`burst\` elements of \`size\` characters as it starts; then one per element it receives, of the size it names, until
// one tagged "stop")
const Echo = Actor.define("echoasb", { make: { n: Schema.String }, methods: {
  echo: { argument: { burst: Schema.Number, size: Schema.Number }, receives: Schema.Struct({ tag: Schema.String, size: Schema.Number }), emits: Schema.String, result: Schema.String } } })
const fill = (tag, size) => tag + "x".repeat(Math.max(0, size - tag.length))
const echo = Actor.implement(Echo)({
  methods: {
    echo: Method.implement(Echo.methods.echo)({
      state: Schema.Number,
      on: {
        start: ({ argument, emit }) => ({ state: 0, do: Array.from({ length: argument.burst }, (_, i) => emit(fill("b" + i + ":", argument.size))) }),
        received: ({ state, element, emit, succeed }) => element.tag === "stop" ? [succeed("stopped")] : { state: state + 1, do: [emit(fill(element.tag, element.size))] }
      }
    })
  }
})
const hosted = host({ actors: [echo] })
const realNow = Date.now.bind(Date)
const clock = (globalThis.__clockAsb ??= { skew: 0 })
Date.now = () => realNow() + clock.skew
// (the storage refusing, while planned: any one write deleting more than \`maxDeletes\` keys; and the next
// \`refuseDeletes\` writes deleting a kept element)
const plan = (globalThis.__planAsb ??= { maxDeletes: Infinity, refuseDeletes: 0, refused: 0 })
const keptKey = (k) => k.startsWith("cout:")
const guarded = (storage, counting) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "delete") return (a, ...r) => {
    const keys = Array.isArray(a) ? a : [a]
    if (counting) counting.n += keys.length
    if (keys.length > plan.maxDeletes || (counting && counting.n > plan.maxDeletes)) { plan.refused++; throw new Error("the storage refuses so large a write (planned)") }
    if (plan.refuseDeletes > 0 && keys.some(keptKey)) { plan.refuseDeletes--; plan.refused++; throw new Error("the storage is busy (planned)") }
    return v.call(t, a, ...r)
  }
  if (k === "transaction") return (f, ...r) => v.call(t, (txn) => f(guarded(txn, { n: 0 })), ...r)
  return v.bind(t)
} })
// (an object's own routes: evicted; its keys; what it keeps for a handle; its alarm, and running it)
// (\`delayReattach\`: a reattach's read of what is kept is answered that many ms late, after its step ends: an element
// answered in between falls in the gap between reading and attaching)
const hooks = (globalThis.__hooksAsb ??= { delayReattach: 0 })
export class ShemActor extends hosted.ShemActor {
  constructor(state, env) {
    super(new Proxy(state, { get: (t, k) => k === "storage" ? guarded(t.storage) : (typeof t[k] === "function" ? t[k].bind(t) : t[k]) }), env)
    this.raw = state
  }
  keptElements(handle) {
    const out = super.keptElements(handle)
    if (hooks.delayReattach > 0) { this.delayAfter = hooks.delayReattach; hooks.delayReattach = 0 }
    return out
  }
  serial(f) {
    return super.serial(f).then(async (r) => {
      const d = this.delayAfter
      if (d) { this.delayAfter = 0; await new Promise((res) => setTimeout(res, d)) }
      return r
    })
  }
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/evict") { this.raw.abort("evicted"); return new Response("evicted") }
    if (url.pathname === "/alarm") { try { await this.alarm(); return new Response("ran") } catch (e) { return new Response("refused: " + (e?.message ?? e), { status: 500 }) } }
    if (url.pathname === "/stats") {
      const { handle } = await request.json()
      const all = await this.raw.storage.list()
      const kept = [...all.keys()].filter((k) => k.startsWith("cout:" + handle + ":"))
      return Response.json({
        kept: kept.length, ns: kept.map((k) => Number(k.slice(("cout:" + handle + ":").length))),
        count: all.get("cel:" + handle) ?? null, away: all.get("caway:" + handle) ?? null,
        purges: [...all.keys()].filter((k) => k.startsWith("purge:")), checks: [...all.keys()].filter((k) => k.startsWith("crel:")),
        alarm: await this.raw.storage.getAlarm()
      })
    }
    return super.fetch(request)
  }
}
const named = (env, name) => env.SHEM.get(env.SHEM.idFromName(name))
const to = (env, name, path, body) => named(env, name).fetch("https://shem" + path, { method: "POST", body: JSON.stringify({ name, ...body }) })
export default {
  async fetch(request, env) {
    const url = new URL(request.url)
    const q = Object.fromEntries(url.searchParams)
    if (url.pathname === "/skew") { clock.skew += Number(q.by); return new Response(String(clock.skew)) }
    if (url.pathname === "/plan") { Object.assign(plan, JSON.parse(await request.text())); return new Response(String(plan.refused)) }
    if (url.pathname === "/hooks") { Object.assign(hooks, JSON.parse(await request.text())); return new Response("hooked") }
    if (url.pathname === "/call") return to(env, q.name, "/call", { method: "echo", argument: { burst: Number(q.burst), size: Number(q.size) }, handle: q.handle, numbered: true })
    if (url.pathname === "/reattach") return to(env, q.name, "/reattach", { handle: q.handle })
    if (url.pathname === "/ack") return to(env, q.name, "/ack", { acks: [{ handle: q.handle, n: Number(q.n) }] })
    if (url.pathname === "/feed") return to(env, q.name, "/feed", { handle: q.handle, value: { tag: q.tag, size: Number(q.size ?? 10) } })
    if (["/evict", "/alarm", "/stats"].includes(url.pathname)) { try { return await to(env, q.name, url.pathname, { handle: q.handle }) } catch (e) { return new Response(String(e)) } }
    return new Response("not found", { status: 404 })
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-asb-"))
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const qs = (o) => new URLSearchParams(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]))).toString()
// (over connections kept open: test/send.mjs)
// (a write, POST, unkeyed: never sent again; a read, `/stats`, a GET, sent again when workerd closed its kept-open
// connection unread, ticket 624)
const post = async (path, query, body = "") => {
  const r = await send(mf, `http://shem${path}?${qs(query)}`, { method: "POST", /* write */ body, signal: AbortSignal.timeout(30000) })
  return { status: r.status, text: await r.text() }
}
const stats = async (name, handle) => JSON.parse(await (await send(mf, `http://shem/stats?${qs({ name, handle })}`, { signal: AbortSignal.timeout(30000) })).text())
const skew = (ms) => post("/skew", { by: ms })
const plan = (p) => post("/plan", {}, JSON.stringify(p))
/** A stream from the object (`/call` or `/reattach`): its lines as they come, parsed; `until(k)` waits for k of them. */
const listen = async (path, query) => {
  // (`/call` a write; `/reattach` a read, a GET: ticket 624)
  const r = await send(mf, `http://shem${path}?${qs(query)}`, path === "/reattach" ? {} : { method: "POST", /* write */ body: "" })
  const lines = []
  let ended = false, error
  const reading = (async () => {
    const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
    let rest = ""
    try {
      for (;;) {
        const { done, value } = await reader.read()
        const parts = (rest + (value ?? "")).split("\n")
        rest = done ? "" : parts.pop() ?? ""
        for (const l of parts) if (l.trim() !== "") lines.push(JSON.parse(l))
        if (done) break
      }
    } catch (e) { error = e }
    ended = true
  })()
  const until = async (k, ms = 20000) => {
    const start = Date.now()
    while (lines.length < k) { if (ended) throw new Error(`the stream ended after ${lines.length} line(s), not ${k}: ${error ?? ""}`); if (Date.now() - start > ms) throw new Error(`only ${lines.length} line(s) of ${k} in ${ms} ms`); await sleep(20) }
    return lines
  }
  return { lines, until, reading, get ended() { return ended } }
}
const feed = async (name, handle, tag, size = 10) => {
  const r = await post("/feed", { name, handle, tag, size })
  assert.equal(r.status, 200, `a feed was refused: ${r.text}`)
}
const evict = (name) => post("/evict", { name })
const alarm = (name) => post("/alarm", { name })
/** The alarm run until nothing is left to delete (a run a refused write cut short comes back: here, run again at
 *  once), at most `tries` times; how many runs it took. */
const alarmUntilRan = async (name, tries = 10) => {
  for (let i = 0; i < tries; i++) { await alarm(name); if ((await stats(name, "")).purges.length === 0) return i + 1 }
  throw new Error(`still deleting after ${tries} runs of the alarm`)
}
const saved = console.error
try {
  console.error = () => {}
  /** A feed that has not been answered within `ms` (its turn waits for room): its answer, to await later. */
  const stuck = async (name, handle, tag, size, ms = 1500) => {
    const p = post("/feed", { name, handle, tag, size })
    const first = await Promise.race([p.then(() => "answered"), sleep(ms).then(() => "waiting")])
    assert.equal(first, "waiting", `a feed past the bound was answered at once, ${tag}`)
    return { answer: p }
  }
  const elementsOf = (lines) => lines.filter((l) => "element" in l)
  const ackLines = (lines) => lines.filter((l) => l.ack === true).length
  await check("ASB-CF1 an actor's attached caller that does not acknowledge: the object keeps at most 8,000,000 characters of elements for it, and the turn that would keep more waits, the caller asked to acknowledge; acknowledged, it goes on; the caller is never let go, and hears every element, each once, then the end", async () => {
    const name = "echoasb/arg:" + JSON.stringify({ n: "bound" }), handle = "ext-bound"
    const s = await listen("/call", { name, handle, burst: 0, size: 0 })
    let peak = 0, waited = 0
    for (let i = 0; i < 100; i++) {
      // (an element of 100,000 characters is 100,002 of JSON: 79 of them fit in 8,000,000, 80 do not)
      if ((await stats(name, handle)).kept === 79) {
        const waiting = await stuck(name, handle, `e${i}:`, 100_000)
        waited++
        assert.equal((await stats(name, handle)).kept, 79, "kept more while the turn waited")
        assert.ok(ackLines(s.lines) >= 1, "the caller was not asked to acknowledge")
        await s.until(i)
        assert.equal((await post("/ack", { name, handle, n: i })).status, 200)
        const r = await waiting.answer
        assert.equal(r.status, 200, r.text)
      } else await feed(name, handle, `e${i}:`, 100_000)
      peak = Math.max(peak, (await stats(name, handle)).kept)
    }
    console.log(`  (the object kept ${peak} element(s) at its peak; ${waited} turn(s) waited)`)
    assert.ok(peak === 79 && waited >= 1, `the object kept ${peak} elements of 100,002 characters at its peak, ${waited} turn(s) waited`)
    const after = await stats(name, handle)
    assert.notEqual(after.count?.off, true, `the caller was let go: ${JSON.stringify(after.count)}`)
    await feed(name, handle, "stop")
    await s.reading
    const els = elementsOf(s.lines)
    assert.equal(els.length, 100)
    els.forEach((l, i) => { assert.equal(l.n, i); assert.equal(l.element.slice(0, String(i).length + 2), `e${i}:`) })
    assert.deepEqual(s.lines.at(-1), { _tag: "Success", value: "stopped", n: 100 })
  })
  await check("ASB-CF2 an element longer than 8,000,000 characters is kept alone; the next waits until it is acknowledged", async () => {
    const name = "echoasb/arg:" + JSON.stringify({ n: "alone" }), handle = "ext-alone"
    const s = await listen("/call", { name, handle, burst: 0, size: 0 })
    await feed(name, handle, "big:", 9_000_000)
    assert.equal((await stats(name, handle)).kept, 1)
    const waiting = await stuck(name, handle, "small:", 10)
    assert.equal((await stats(name, handle)).kept, 1)
    await s.until(1)
    assert.ok(ackLines(s.lines) >= 1, "the caller was not asked to acknowledge")
    assert.equal((await post("/ack", { name, handle, n: 1 })).status, 200)
    assert.equal((await waiting.answer).status, 200)
    assert.deepEqual((await stats(name, handle)).ns, [1])
    await feed(name, handle, "stop")
    await s.reading
    assert.deepEqual(elementsOf(s.lines).map((l) => l.n), [0, 1])
    assert.deepEqual(s.lines.at(-1), { _tag: "Success", value: "stopped", n: 2 })
  })
  await check("ASB-CF7 a turn waiting for room for a caller cut off waits while the caller may come back, and goes on once its lease has lapsed 10 s and its call is fenced: the invocation interrupted, what was kept deleted (from the alarm); the caller, back, hears interruption", async () => {
    const name = "echoasb/arg:" + JSON.stringify({ n: "away" }), handle = "ext-away"
    const s = await listen("/call", { name, handle, burst: 0, size: 0 })
    await feed(name, handle, "big:", 9_000_000)
    await s.until(1)
    await evict(name)   // (the caller cut off)
    const waiting = await stuck(name, handle, "next:", 10)
    await alarm(name)
    const marked = await stats(name, handle)
    assert.ok(marked.away !== null, `the caller was not marked cut off: ${JSON.stringify(marked)}`)
    assert.equal(marked.kept, 1, "let go before its lease lapsed")
    await skew(11_000)
    await alarm(name)
    const r = await Promise.race([waiting.answer, sleep(12_000).then(() => ({ status: 0, text: "still waiting 12 s after the call was fenced" }))])
    assert.equal(r.status, 200, r.text)
    await alarmUntilRan(name)
    const after = await stats(name, handle)
    assert.equal(after.kept, 0)
    const back = await listen("/reattach", { name, handle })
    await back.reading
    assert.ok(elementsOf(back.lines).length === 0, `given elements kept for a caller fenced: ${JSON.stringify(back.lines).slice(0, 200)}`)
    assert.equal(back.lines.at(-1)?._tag, "Interrupt", JSON.stringify(back.lines.at(-1)))
  })
  await check("ASB-CF3 the 10 s a caller cut off has run from when the object first found it so, kept in storage: evicted again at 6 s, the object still fences its call at 11", async () => {
    const name = "echoasb/arg:" + JSON.stringify({ n: "clock" }), handle = "ext-clock"
    const s = await listen("/call", { name, handle, burst: 2, size: 10 })
    await s.until(2)
    await evict(name)
    await feed(name, handle, "a1:")
    await alarm(name)   // (found cut off from here)
    assert.ok((await stats(name, handle)).away !== null)
    await skew(6_000)
    await evict(name)
    await feed(name, handle, "a2:")
    await alarm(name)
    assert.equal((await stats(name, handle)).kept, 4, "fenced before 10 s")
    await skew(5_000)
    await evict(name)
    await alarmUntilRan(name)
    const after = await stats(name, handle)
    assert.equal(after.kept, 0, `11 s cut off, its lease lapsed, the object still keeps ${after.kept} element(s) for the caller`)
    assert.equal(after.count, null, "the invocation fenced (interrupted: its count gone with it)")
    assert.equal(after.away, null)
  })
  await check("ASB-CF4 an invocation that goes quiet with elements kept for a caller cut off: its object's alarm, set while they are kept, fences its call once the caller's lease has lapsed, with no further element", async () => {
    const name = "echoasb/arg:" + JSON.stringify({ n: "quiet" }), handle = "ext-quiet"
    const s = await listen("/call", { name, handle, burst: 3, size: 10 })
    await s.until(3)
    const before = await stats(name, handle)
    assert.equal(before.kept, 3)
    assert.ok(before.alarm !== null, `no alarm set while elements are kept: ${JSON.stringify(before)}`)
    await evict(name)
    await skew(5_000)
    await alarmUntilRan(name)
    const between = await stats(name, handle)
    assert.equal(between.kept, 3, "fenced before the caller's lease lapsed")
    assert.ok(between.away !== null && between.alarm !== null, JSON.stringify(between))
    await skew(11_000)
    await alarmUntilRan(name)
    const after = await stats(name, handle)
    assert.equal(after.kept, 0, `a quiet invocation still keeps ${after.kept} element(s) for a caller whose lease lapsed`)
    assert.equal(after.away, null)
  })
  await check("ASB-CF5 letting go of 1,500 kept elements deletes them in batches, each its own write: a storage that refuses any write deleting more than 300 keys, and refuses one batch besides, still loses none of the caller's turns, and keeps nothing at the end", async () => {
    const name = "echoasb/arg:" + JSON.stringify({ n: "many" }), handle = "ext-many"
    const s = await listen("/call", { name, handle, burst: 1500, size: 10 })
    await s.until(1500)
    await evict(name)
    await feed(name, handle, "m1:")
    await alarm(name)   // (found cut off from here)
    await skew(11_000)
    await plan({ maxDeletes: 300, refuseDeletes: 1, refused: 0 })
    await feed(name, handle, "m2:")
    const runs = await alarmUntilRan(name, 10)
    const after = await stats(name, handle)
    const refused = Number((await plan({ maxDeletes: Number.MAX_SAFE_INTEGER, refuseDeletes: 0 })).text)
    assert.equal(after.kept, 0, `still kept: ${after.kept}`)
    assert.deepEqual(after.purges, [])
    assert.ok(refused >= 1 && runs >= 2, `the planned refusal did not happen (${refused} refused, ${runs} run(s))`)
  })
  await check("ASB-CF6 a caller reconnecting (/reattach) while an element is answered between reading what is kept and attaching: it hears every element, each once, in order", async () => {
    const name = "echoasb/arg:" + JSON.stringify({ n: "gap" }), handle = "ext-gap"
    const first = await listen("/call", { name, handle, burst: 2, size: 10 })
    await first.until(2)
    await evict(name)
    await feed(name, handle, "g2:")   // (kept for the caller, cut off)
    assert.equal((await post("/hooks", {}, JSON.stringify({ delayReattach: 1500 }))).text, "hooked")
    const again = await listen("/reattach", { name, handle })
    await sleep(500)
    await feed(name, handle, "g3:")   // (answered in the gap)
    await sleep(1500)
    await feed(name, handle, "g4:")
    await feed(name, handle, "stop")
    const lines = await again.until(4)
    await again.reading
    const ns = again.lines.filter((l) => "element" in l).map((l) => l.n)
    assert.deepEqual([...new Set(ns)].sort((a, b) => a - b), [0, 1, 2, 3, 4], `the caller missed an element: ${JSON.stringify(again.lines)}`)
    for (let i = 1; i < ns.length; i++) assert.ok(ns[i] >= ns[i - 1], `out of order: ${JSON.stringify(ns)}`)
    assert.deepEqual(lines.at(-1), { _tag: "Success", value: "stopped", n: 5 })
  })
} finally { console.error = saved; await mf.dispose(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
