// Turns that wait for room for a caller's elements, on Miniflare (audit 6, findings 13, 14 and 16). An actor's turn
// that would keep more for a caller over HTTP than 10,000 elements or 8,000,000 characters waits for room; these checks
// hold what happens around such a wait to what memory does, where nothing waits:
//
// - RW-CF1 (finding 14): a kept interruption (`cstop:`, its turn's write refused) whose turn then has no room is tried
//   again once the caller acknowledges, not on a timer. Before, the alarm tried it every 200 ms, each try restoring
//   the actor and undoing the turn, for as long as 15 minutes while a caller was away. Evicted while it waits, the
//   object tries it again as it next loads.
// - RW-CF2 (finding 16): what a caller sends an invocation whose invoke waits for room is applied after the invoke, as
//   on memory. Before, the elements went ahead of it, the actor, which did not yet serve the invocation, dropped them,
//   and the invocation waited for ever for them.
// - RW-CF3 (finding 16): a caller's interruption of an invocation whose invoke waits for room is applied after it, and
//   the invocation ends. Before, the interruption went ahead and was dropped, and the invocation, applied later, went
//   on with no one waiting.
// - RW-CF4 (finding 13): an actor restored by a wire whose turn then waits for room (undone, to be tried again) still
//   asks again for the function calls it waits on, once that turn is applied. Before, the turn undone dropped the asks
//   with its outbox, and the turn tried again found the actor loaded, so a call whose function object had lost its run
//   waited on that object's watchdog (here kept from running, so it waited for ever).
//
// The calls go straight to the actors' objects (`/call`, `/feed`, `/interrupt`, `/reattach`, `/ack`), as the Worker's
// port makes them, so each check controls when its caller acknowledges, is cut off and is back. Each waits on what
// it can see (lines of a stream, keys in storage, runs recorded), with a deadline that fails the check, never a fixed
// time, except RW-CF1's window counting the alarm's tries.
//
// Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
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
import { Actor, Call, Fn, Method, Timer } from "shem"
import { host } from "./shem-cloudflare.js"
import { withLongPoll } from "../test/long-poll-worker.mjs"
const fill = (tag, size) => tag + "x".repeat(Math.max(0, size - tag.length))
// (a hub: \`watch\` streams what the hub's other methods emit on it, until \`close\`; \`poke\` emits one element of \`size\`
// characters on every watch; \`work\` parks, emitting one, and its interruption, heard by the hub, emits one of
// 1,000,000; \`take\` receives strings, emitting one of 1,000,000 on every watch as it starts, until "stop", then answers
// how many it had; \`count\`, how many \`work\` and \`take\` it serves)
const Hub = Actor.define("hubrw", { make: { n: Schema.String }, methods: {
  watch: { emits: Schema.String, result: Schema.Number },
  close: {},
  poke: { argument: { size: Schema.Number } },
  work: { argument: { size: Schema.Number } },
  take: { receives: Schema.String, result: Schema.Number },
  count: { result: Schema.Number } } })
const WatchHandle = Fn.incomingSchema(Hub.methods.watch)
const hub = Actor.implement(Hub)({
  provides: ({ serving }) => ({ watchers: Object.values(serving.watch ?? {}) }),
  on: { ended: { work: ({ serving, emitFor }) => Object.values(serving.watch).map((h) => emitFor(h, fill("ended:", 1_000_000))) } },
  methods: {
    watch: Method.implement(Hub.methods.watch)({}),
    close: ({ serving, succeedFor }) => Object.values(serving.watch).map((h) => succeedFor(h, 0)),
    poke: ({ argument, serving, emitFor }) => Object.values(serving.watch).map((h) => emitFor(h, fill("poke:", argument.size))),
    work: ({ argument, park, serving, emitFor }) => [park(), ...Object.values(serving.watch).map((h) => emitFor(h, fill("work:", argument.size)))],
    count: ({ serving, succeed }) => [succeed(Object.keys(serving.work ?? {}).length + Object.keys(serving.take ?? {}).length)],
    take: Method.implement(Hub.methods.take)({
      uses: { watchers: Schema.Array(WatchHandle) },
      state: Schema.Number,
      on: {
        start: ({ provided, emitFor }) => ({ state: 0, do: provided.watchers.map((h) => emitFor(h, fill("take:", 1_000_000))) }),
        received: ({ state, element, succeed }) => element === "stop" ? [succeed(state)] : { state: state + 1 }
      }
    })
  }
})
// (RW-CF4: a pump streams \`count\` elements of \`size\` characters, one per timer; a relay calls it and the function
// \`slow\` at once, emits what the pump emits, and answers once \`slow\` has, which waits until released)
const Pump = Actor.define("pumprw", { make: { n: Schema.String }, methods: {
  pump: { argument: { count: Schema.Number, size: Schema.Number }, emits: Schema.String, result: Schema.Number } } })
const pump = Actor.implement(Pump)({
  methods: {
    pump: Method.implement(Pump.methods.pump)({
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
const Slow = Fn.define("slowrw", { argument: { id: Schema.String }, result: Schema.String })
const runs = (globalThis.__runsRw ??= {}), released = (globalThis.__releasedRw ??= {})
const slow = Fn.implement(Slow)(({ id }) => Effect.promise(async () => {
  runs[id] = (runs[id] ?? 0) + 1
  while (!released[id]) await new Promise((r) => setTimeout(r, 10))
  return "slow done"
}))
const Relay = Actor.define("relayrw", { make: { n: Schema.String }, methods: {
  go: { argument: { id: Schema.String, count: Schema.Number, size: Schema.Number }, emits: Schema.String, result: Schema.String } } })
const relay = Actor.implement(Relay)({
  methods: {
    go: Method.implement(Relay.methods.go)({
      calls: { p: Call.one(Pump.methods.pump), s: Call.one(Slow) },
      on: {
        start: ({ argument, request }) => [request.p({ count: argument.count, size: argument.size }, Actor.idFor(Pump)({ n: argument.id })), request.s({ id: argument.id })],
        emitted: { p: ({ element, emit }) => [emit(element)] },
        response: { s: ({ succeed }) => [succeed("done")] }
      }
    })
  }
})
const hosted = host({ actors: [hub, pump, relay], functions: slow })
// (\`dropping\`: a write of a snapshot that no longer holds this text, a handle, is refused, as a full storage refuses
// it: the turn that ends that invocation; \`noWatchdog\`: a function object's alarm does nothing; \`noRelayAlarm\`: a
// relay's alarm does nothing (RW-CF4: so only a wire restores it); by object: how many
// times its alarm ran, how many turns it refused for room, and how many elements were sent to its invocations)
const plan = (globalThis.__planRw ??= { dropping: null, noWatchdog: false, noRelayAlarm: false, refused: 0 })
const counts = (globalThis.__countsRw ??= {})
const countOf = (id) => (counts[id] ??= { alarms: 0, noRoom: 0, feeds: 0 })
const guarded = (storage) => new Proxy(storage, { get: (t, k) => {
  const v = Reflect.get(t, k, t)
  if (typeof v !== "function") return v
  if (k === "put") return (a, ...r) => {
    if (plan.dropping !== null && typeof a === "object" && a !== null && "hostParts" in a && !Object.keys(a).some((key) => key.startsWith("host#") && String(a[key]).includes(plan.dropping))) {
      plan.refused++
      throw new Error("the storage is full (planned)")
    }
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
  async alarm() {
    if (plan.noWatchdog && (await this.raw.storage.list({ prefix: "fcall:", limit: 1 })).size > 0) return
    if (plan.noRelayAlarm && String(await this.raw.storage.get("name")).startsWith("relayrw/")) return
    countOf(this.raw.id.toString()).alarms++
    return super.alarm()
  }
  async fetch(request) {
    const url = new URL(request.url)
    if (url.pathname === "/evict") { this.raw.abort("evicted"); return new Response("evicted") }
    if (url.pathname === "/stats") return Response.json({ keys: [...(await this.raw.storage.list()).keys()], alarm: await this.raw.storage.getAlarm(), ...countOf(this.raw.id.toString()) })
    if (url.pathname === "/feed") countOf(this.raw.id.toString()).feeds++
    const r = await super.fetch(request).catch((e) => { if (String(e?.message ?? e).includes("no room")) countOf(this.raw.id.toString()).noRoom++; throw e })
    return r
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
    const body = request.method === "POST" ? await request.text() : ""
    const arg = body === "" ? undefined : JSON.parse(body)
    if (url.pathname === "/plan") { Object.assign(plan, arg); return Response.json(plan) }
    if (url.pathname === "/runs") return Response.json(runs)
    if (url.pathname === "/release") { released[q.id] = true; return new Response("released") }
    // (an invocation opened with a handle of the test's choosing, its elements numbered, as the Worker's port opens one;
    // \`async\`, triggered)
    if (url.pathname === "/call") return to(env, q.name, "/call", { method: q.method, argument: arg, handle: q.handle, numbered: q.handle?.startsWith("ext-") === true })
    if (url.pathname === "/reattach") return to(env, q.name, "/reattach", { handle: q.handle })
    if (url.pathname === "/ack") return to(env, q.name, "/ack", { acks: [{ handle: q.handle, n: Number(q.n) }] })
    if (url.pathname === "/feed") return to(env, q.name, "/feed", { handle: q.handle, value: arg })
    if (url.pathname === "/interrupt") return to(env, q.name, "/interrupt", { handle: q.handle })
    if (url.pathname === "/evictfn") { try { await to(env, "shem.fn/" + await sha256(q.name), "/evict", {}) } catch {} return new Response("evicted") }
    if (["/evict", "/stats"].includes(url.pathname)) { try { return await to(env, q.name, url.pathname, {}) } catch (e) { return new Response(String(e)) } }
    return new Response("not found", { status: 404 })
  }
})
`
const dir = tempDir(join(tmpdir(), "shem-cf-rw-"))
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
/** What each check opened that is still open, closed as the check ends, passed or failed: each request aborted, its
 *  body ended, its answer cancelled. (Miniflare's dispose closes its dispatcher, which waits for every request still in
 *  flight: a check that failed with a stream open, its runtime gone, left the test waiting for ever.) */
const opened = new Set()
const closeOpened = () => { for (const close of opened) { try { close() } catch {} } opened.clear() }
/** `p`, failing with `what` once `ms` have passed: every wait here ends, and a hang reads as a failure. */
const within = (ms, what, p) => {
  let timer
  return Promise.race([p, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: not within ${ms / 1000} s`)), ms) })]).finally(() => clearTimeout(timer))
}
/** Miniflare disposed, within 60 s (a failure, not a hang, should it never finish). */
const teardown = async () => {
  closeOpened()
  try { await within(60_000, "Miniflare's dispose", mf.dispose()) } catch (e) { failed = true; console.log(`not ok - teardown\n  ${e?.message ?? e}`) }
}
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 12).join("\n  ")}`) }
  finally { closeOpened() }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const qs = (o) => new URLSearchParams(Object.fromEntries(Object.entries(o).map(([k, v]) => [k, String(v)]))).toString()
const post = async (path, query, body, ms = 60000) => {
  const r = await dispatch(mf, `http://shem${path}?${qs(query)}`, { method: "POST", body: body === undefined ? "" : JSON.stringify(body), signal: AbortSignal.timeout(ms) })
  return { status: r.status, text: await r.text() }
}
const stats = async (name) => JSON.parse((await post("/stats", { name })).text)
const plan = (p) => post("/plan", {}, p)
/** Wait until `f()` holds, failing with `what` after `ms`: each look's requests long polls, answered as what they ask
 *  changes (test/long-poll.mjs). */
const until = async (what, f, ms = 20000) => {
  const start = Date.now()
  const heard = newPoll()
  for (;;) { const v = await pollWith(heard, f); if (v) return v; if (Date.now() - start > ms) throw new Error(`${what}: not within ${ms / 1000} s`) }
}
/** A stream from an object (`/call`, `/reattach`): its lines as they come, parsed; `has(f)`, waiting for a line. */
const listen = async (path, query, body) => {
  const gone = new AbortController()
  const r = await mf.dispatchFetch(`http://shem${path}?${qs(query)}`, { method: "POST", body: body === undefined ? "" : JSON.stringify(body), signal: gone.signal })
  const lines = []
  let ended = false, error
  // (each line, and the end, wakes what waits on the stream, \`has\`)
  let arrived = () => {}
  let next = new Promise((r) => { arrived = r })
  const changed = () => { const was = arrived; next = new Promise((r) => { arrived = r }); was() }
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
  opened.add(() => { void reader.cancel().catch(() => {}); gone.abort() })
  const reading = (async () => {
    let rest = ""
    try {
      for (;;) {
        const { done, value } = await reader.read()
        const parts = (rest + (value ?? "")).split("\n")
        rest = done ? "" : parts.pop() ?? ""
        for (const l of parts) if (l.trim() !== "") lines.push(JSON.parse(l))
        changed()
        if (done) break
      }
    } catch (e) { error = e }
    ended = true
    changed()
  })()
  /** The first line that `f` holds of, as it comes (failing with `what` after `ms`, or should the stream end first). */
  const has = async (what, f, ms = 20000) => {
    const deadline = Date.now() + ms
    for (;;) {
      const l = lines.find(f)
      if (l !== undefined) return l
      if (ended) throw new Error(`${what}: the stream ended (${error ?? "done"}) after ${JSON.stringify(lines.map(brief))}`)
      const left = deadline - Date.now()
      if (left <= 0) throw new Error(`${what}: not within ${ms / 1000} s`)
      await within(left, what, next).catch(() => {})
    }
  }
  // (\`reading\`: until the stream ends, within 30 s)
  return { lines, get reading() { return within(30_000, `the stream from ${path} ending`, reading) }, has, get ended() { return ended } }
}
/** A line as logged: an element's tag, not its megabyte. */
const brief = (l) => "element" in l ? { element: String(l.element).slice(0, 8), n: l.n } : l
const elements = (lines) => lines.filter((l) => "element" in l)
const tagged = (tag) => (l) => "element" in l && String(l.element).startsWith(tag)
const MB = 1_000_000
const saved = console.error
try {
  console.error = () => {}
  await check("RW-CF1 a kept interruption (its turn's write refused) whose turn then has no room for a caller's elements is tried again once the caller acknowledges, not on a timer (no alarm runs while it waits); evicted meanwhile, the object tries it again as it next loads; applied, it is no longer kept, and the invocation is no longer served", async () => {
    const name = "hubrw/arg:" + JSON.stringify({ n: "stop" })
    const w = await listen("/call", { name, method: "watch", handle: "ext-w1" })
    const k = await listen("/call", { name, method: "work", handle: "ext-k1" }, { size: 10 })
    await w.has("the work's element", tagged("work:"))
    // (the interruption's turn refused: the stop is kept)
    await plan({ dropping: "ext-k1" })
    assert.equal((await post("/interrupt", { name, handle: "ext-k1" })).status, 200)
    await until("the stop kept", async () => (await stats(name)).keys.includes("cstop:ext-k1"))
    // (the caller's room filled: 7 elements of 1,000,002 characters, beside the work's; the interruption's turn adds one more)
    for (let i = 0; i < 7; i++) assert.equal((await post("/call", { name, method: "poke", handle: `xc-p1-${i}` }, { size: MB })).status, 200)
    await w.has("the seventh poke", (l) => l.n === 7)
    // (the storage takes the turn now, but the turn has no room: tried once more, from the alarm, and then not again)
    await plan({ dropping: null })
    const before = (await stats(name)).alarms
    await until("the alarm tried the stop again", async () => (await stats(name)).alarms > before)
    await until("the alarm's run over", async () => { const s = await stats(name); return s.alarm === null || s.alarm > Date.now() + 60_000 }, 5000).catch(() => undefined)
    const from = await stats(name)
    assert.ok(from.keys.includes("cstop:ext-k1"), "the stop was applied without room")
    // (a window of 3 s, counting the alarm's runs: before, every 200 ms)
    await sleep(3000)
    const to = await stats(name)
    console.log(`  (the alarm ran ${to.alarms - from.alarms} time(s) in 3 s while the stop waited for room)`)
    assert.ok(to.alarms - from.alarms <= 1, `the alarm tried the stop ${to.alarms - from.alarms} times in 3 s`)
    assert.ok(to.keys.includes("cstop:ext-k1"), "the stop was applied without room")
    // (evicted: what the object knew of the wait is lost; the caller cut off reconnects, and acknowledges what it had)
    await post("/evict", { name })
    await w.reading; await k.reading
    const back = await listen("/reattach", { name, handle: "ext-w1" })
    await back.has("the elements kept, given again", (l) => l.n === 7)
    assert.equal((await post("/ack", { name, handle: "ext-w1", n: 8 })).status, 200)
    await back.has("the interruption's element", tagged("ended:"))
    const after = await stats(name)
    assert.ok(!after.keys.includes("cstop:ext-k1"), `the stop applied is still kept: ${after.keys.join(", ")}`)
    assert.equal((await post("/call", { name, method: "count", handle: "xc-c1" })).text.trim(), JSON.stringify({ _tag: "Success", value: 0 }))
    assert.equal((await post("/call", { name, method: "close", handle: "xc-x1" })).status, 200)
    await back.reading
    assert.deepEqual(elements(w.lines).concat(elements(back.lines).filter((l) => l.n > 7)).map((l) => l.n), [0, 1, 2, 3, 4, 5, 6, 7, 8])
  })
  await check("RW-CF2 a caller's elements sent to an invocation whose invoke waits for room are applied after it, as on memory: the invocation hears all of them and ends", async () => {
    const name = "hubrw/arg:" + JSON.stringify({ n: "take" })
    const w = await listen("/call", { name, method: "watch", handle: "ext-w2" })
    for (let i = 0; i < 7; i++) assert.equal((await post("/call", { name, method: "poke", handle: `xc-p2-${i}` }, { size: MB })).status, 200)
    await w.has("the seventh poke", (l) => l.n === 6)
    // (its invoke emits one of 1,000,002 characters on the watch: no room, so it waits, and the watch is asked to acknowledge)
    const t = await listen("/call", { name, method: "take", handle: "ext-t2" })
    await w.has("the watch asked to acknowledge", (l) => l.ack === true)
    // (what the take's caller sends, in order, each once the one before is answered, as the Worker's port sends them)
    const fed = (async () => {
      for (const v of ["a", "b", "stop"]) { const r = await post("/feed", { name, handle: "ext-t2" }, v); assert.equal(r.status, 200, r.text) }
    })()
    // (the first element reaches the object before the watch acknowledges: before, it was answered at once, dropped)
    await until("the first element sent", async () => (await stats(name)).feeds >= 1)
    assert.equal((await post("/ack", { name, handle: "ext-w2", n: 7 })).status, 200)
    await w.has("the take's element", tagged("take:"))
    await fed
    await t.has("the take's end", (l) => l._tag !== undefined, 15000)
    assert.deepEqual(t.lines.at(-1), { _tag: "Success", value: 2, n: 0 })
    assert.equal((await post("/call", { name, method: "close", handle: "xc-x2" })).status, 200)
    await w.reading
  })
  await check("RW-CF3 a caller's interruption of an invocation whose invoke waits for room is applied after it, as on memory: the invocation ends, and is not left running with no one waiting", async () => {
    const name = "hubrw/arg:" + JSON.stringify({ n: "interrupt" })
    const w = await listen("/call", { name, method: "watch", handle: "ext-w3" })
    for (let i = 0; i < 7; i++) assert.equal((await post("/call", { name, method: "poke", handle: `xc-p3-${i}` }, { size: MB })).status, 200)
    await w.has("the seventh poke", (l) => l.n === 6)
    const k = await listen("/call", { name, method: "work", handle: "ext-k3" }, { size: MB })
    await w.has("the watch asked to acknowledge", (l) => l.ack === true)
    const stopped = post("/interrupt", { name, handle: "ext-k3" })
    assert.equal((await post("/ack", { name, handle: "ext-w3", n: 7 })).status, 200)
    await w.has("the work's element", tagged("work:"))
    assert.equal((await within(60_000, "the interruption answered", stopped)).status, 200)
    await w.has("the interruption's element", tagged("ended:"))
    assert.equal((await post("/call", { name, method: "count", handle: "xc-c3" })).text.trim(), JSON.stringify({ _tag: "Success", value: 0 }), "the invocation interrupted is still served")
    assert.equal((await post("/call", { name, method: "close", handle: "xc-x3" })).status, 200)
    await w.reading
    // (k's stream not awaited: it is closed with what the check opened)
  })
  await check("RW-CF4 an actor restored by a wire whose turn waits for room still asks again for the function call it waits on, whose function object lost its run (its watchdog kept from running): the call runs again, and the actor answers once it has", async () => {
    const id = "resend", name = "relayrw/arg:" + JSON.stringify({ n: id })
    // (the relay's alarm held: it would restore the relay itself, which sends its asks with no turn undone, so the
    // relay is restored only by a wire, the pump's element sent again, whose turn is undone for room)
    await plan({ noWatchdog: true, noRelayAlarm: true })
    const g = await listen("/call", { name, method: "go", handle: "ext-g4" }, { id, count: 9, size: MB })
    // (7 elements of 1,000,002 characters kept for the caller; the pump's eighth has no room, and its sender holds it)
    await g.has("the seventh element", (l) => l.n === 6)
    await until("the slow call running", async () => JSON.parse((await post("/runs", {})).text)[id] === 1)
    await until("the pump's eighth element refused for room", async () => (await stats(name)).noRoom > 0)
    // (the slow call's run lost with its function object; the relay, evicted, restored by the pump's element sent again,
    // whose turn waits for room. Looking at its caller's lease on that load restores nothing: shem/internal/bounds.ts)
    assert.equal((await post("/evictfn", { name })).text, "evicted")
    await post("/evict", { name })
    await g.reading
    // (the pump's element sent again restores the relay, and waits for room again)
    const refused = (await stats(name)).noRoom
    await until("the pump's element refused again by the relay restored", async () => (await stats(name)).noRoom > refused)
    const back = await listen("/reattach", { name, handle: "ext-g4" })
    await back.has("the elements kept, given again", (l) => l.n === 6)
    assert.equal((await post("/ack", { name, handle: "ext-g4", n: 7 })).status, 200)
    await until("the slow call run again", async () => JSON.parse((await post("/runs", {})).text)[id] === 2, 20000)
    await back.has("the ninth element", (l) => l.n === 8)
    await post("/release", { id })
    await back.has("the end", (l) => l._tag !== undefined)
    assert.deepEqual(back.lines.at(-1), { _tag: "Success", value: "done", n: 9 })
    assert.deepEqual(elements(back.lines).map((l) => l.n), [0, 1, 2, 3, 4, 5, 6, 7, 8])
    await plan({ noWatchdog: false, noRelayAlarm: false })
  })
} finally { console.error = saved; await teardown(); rmSync(dir, { recursive: true, force: true }) }
process.exit(failed ? 1 : 0)
