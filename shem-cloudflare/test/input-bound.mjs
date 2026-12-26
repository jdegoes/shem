// What a callee holds of a sender's input is bounded on Cloudflare as on every provider (ticket 111,
// shem/internal/bounds.ts): a sender waits once its callee holds `HELD_INPUT_ELEMENTS` (10,000) of what it sent
// unapplied, or `HELD_INPUT_CHARS` (8,000,000) characters of their JSON, and an actor caller holds at most `HELD_ELEMENTS`
// (`HELD_CHARS`) of its callee's output unapplied before the callee's turn waits. An element is applied once the turn
// handling it is stored, or once a function call's run takes it. The same checks as code/shem/test/input-bound.ts
// (IB1 to IB4) and code/shem-cluster/test/input-bound.ts, by characters: elements of 1,000,000 characters of JSON, 8
// of which fill a stream. The caller is Effect code in a function object (`ibdrivecf`, served at `/fn/`), fed from a
// counter (`pulled`: how many its call took from its input), reading only the first element of its output:
//
// - IBCF1: to an actor echoing each element: the actor's turns wait for room for the caller's output (8 held), the
//   caller's input waits behind them (8), so the caller takes 17 or 18 (the first read, one in hand). Before, the
//   Worker's port sent each element as it came, `/feed` waiting on the turn, the rest queued in memory unbounded.
// - IBCF2: through an actor relaying to an echoing actor: each of the four streams holds 8 (the caller's input to the
//   relay, the relay's to the echo through its outbox, the echo's output to the relay through its outbox, the relay's
//   to the caller), so 33 or 34. Before, a turn sent on a stream between actors whatever its receiver held: kept in
//   the sender's outbox, unbounded.
// - IBCF3: through an actor feeding a function call whose run takes one element, then holds back: the run's input
//   holds 8 untaken (`fin:`, until the function object reports each taken, `/fntook`), the actor's 8: 17 or 18.
//   Before, the function object took each as it came (stored, not taken), unbounded.
// - IBCF4: a client over HTTP to a function the Worker serves (`/fn/ibtake`, its request body read as the call has
//   room), whose run takes one, then holds back: the run's object answers an element once the run takes it, so the
//   body is read for the 1 taken, the 8 untaken, one in hand and what the handler's own readers hold (its decoder's and
//   line splitter's queues, 16 at most, code/shem/test/input-bound.ts's IB8): 10 to 26. Before, `/fn` answered once
//   the element was stored: the body was read unbounded. (Effect code calling a function, `Fn.client`, runs it in its
//   own isolate, its run pulling its input: bounded already, as on memory.) The body is made in the Worker's isolate
//   (`/ibhttp`), so no socket between holds any of it.
//
// - IBCF5: that client going away, its run holding elements untaken: the run is interrupted. Its interruption waits
//   behind its elements only until each is stored (`/fn` answers then, its answer's body ending once taken). Run
//   without `enable_request_signal`, as a deployed Worker may be: with it, the object takes the call's own request
//   aborted for the interruption, and nothing waits behind the elements; without it, the interruption the Worker
//   sends is the only word the run gets.
//
// Then each is let go (the run's gate opened; the caller reads), and every element comes back once, in order.
//
// Handshakes, not times: the caller is told what it took once it took at least the least the bounds let it, and has
// then taken nothing more across 100 rounds of its event loop (each a macrotask); more than the most fails at once.
//
// It bundles the Worker from `src` (esbuild, no type check), or from SHEM_INPUT_BOUND_SRC (test/input-bound-mutants.mjs's
// copies). Each check prints `ok - <name>` or `not ok - <name>`; any failure exits non-zero.
import assert from "node:assert/strict"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { build } from "esbuild"
import { Log, LogLevel, Miniflare } from "./miniflare-temp.mjs"
import { tempDir } from "./temp.mjs"

const source = `
import { Effect, Fiber, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Call, Fn, Method, ShemProvider } from "shem"
import { host } from "./shem-cloudflare.js"
const Echo = Actor.define("ibecho", { make: { name: Schema.String }, methods: { echo: { receives: Schema.String, emits: Schema.String, result: Schema.Number } } })
const echo = Actor.implement(Echo)({ methods: { echo: Method.implement(Echo.methods.echo)({ on: { received: ({ element, emit }) => [emit(element)] } }) } })
const Relay = Actor.define("ibrelay", { make: { name: Schema.String }, methods: { relay: { receives: Schema.String, emits: Schema.String, result: Schema.Number } } })
const relay = Actor.implement(Relay)({
  methods: {
    relay: Method.implement(Relay.methods.relay)({
      calls: { e: Call.one(Echo.methods.echo) },
      on: {
        start: ({ request }) => [request.e(undefined, Actor.idFor(Echo)({ name: "relayed" }))],
        received: ({ element, calls, send }) => calls.e ? [send(calls.e, element)] : [],
        emitted: { e: ({ element, emit }) => [emit(element)] }
      }
    })
  }
})
// (a run that takes one element and answers it, then takes nothing more until its gate opens, then echoes; the gate in
// the isolate every object here shares, a fresh one for each check (\`gates.current\`), which a run takes as it starts:
// a run of an earlier check, still going, keeps its own)
const gates = globalThis.__ibGates ??= { current: undefined }
const freshGate = () => { const g = { took: 0, open: undefined, opened: undefined, interrupted: false }; g.opened = new Promise((r) => { g.open = r }); gates.current = g; return g }
const Take = Fn.define("ibtake", { receives: Schema.String, emits: Schema.String, result: Schema.Number })
const take = Fn.implement(Take)(() => Ch.fromTransform((upstream) => Effect.sync(() => { const gate = gates.current; return (
  Effect.onInterrupt(Effect.suspend(() => { const first = gate.took === 0; return Effect.tap(first ? upstream : Effect.andThen(Effect.promise(() => gate.opened), upstream), () => Effect.sync(() => { gate.took++ })) }), () => Effect.sync(() => { gate.interrupted = true }))) })))
const Feeder = Actor.define("ibfeeder", { make: { name: Schema.String }, methods: { feed: { receives: Schema.String, emits: Schema.String, result: Schema.Number } } })
const feeder = Actor.implement(Feeder)({
  methods: {
    feed: Method.implement(Feeder.methods.feed)({
      calls: { f: Call.one(Take) },
      on: {
        start: ({ request }) => [request.f(undefined)],
        received: ({ element, calls, send }) => calls.f ? [send(calls.f, element)] : [],
        emitted: { f: ({ element, emit }) => [emit(element)] }
      }
    })
  }
})
const SIZE = 1_000_000
const item = (i) => String(i).padStart(6, "0") + "x".repeat(SIZE - 8)
const indexOf = (v) => Number(v.slice(0, 6))
const macrotask = Effect.promise(() => new Promise((r) => setTimeout(r, 0)))
// (the caller: opens its call, fed from a counter, and reads its first element at once, in the background; then
// answers each command: "took" once it stopped taking within [at, most], "open" opening the run's gate, "order" reading
// n more, each the next index)
const Command = Schema.Struct({ op: Schema.String, at: Schema.Number, most: Schema.Number, n: Schema.Number })
const Drive = Fn.define("ibdrivecf", { argument: { mode: Schema.String, name: Schema.String }, receives: Command, emits: Schema.String, result: Schema.String })
const drive = Fn.implement(Drive)(({ mode, name }) => Ch.fromTransform((commands, scope) => Effect.gen(function* () {
  const gate = mode === "feed" ? freshGate() : undefined
  const call = mode === "echo" ? Actor.client(Echo)({ name }).echo() : mode === "relay" ? Actor.client(Relay)({ name }).relay() : Actor.client(Feeder)({ name }).feed()
  const counter = { pulled: 0 }
  const input = Effect.sync(() => item(counter.pulled++))
  const pull = Effect.map(yield* Ch.toTransform(call)(input, scope), indexOf)
  const first = yield* Effect.forkIn(pull, scope)
  let joined = false
  const next = Effect.suspend(() => { if (joined) return pull; joined = true; return Fiber.join(first) })
  return Effect.gen(function* () {
    const c = yield* commands
    if (c.op === "took") {
      while (counter.pulled < c.at) yield* macrotask
      for (let still = 0; still < 100; still++) {
        const before = counter.pulled
        if (before > c.most) return "took " + before + ", past the " + c.most + " the bounds leave it"
        yield* macrotask
        if (counter.pulled !== before) still = 0
      }
      return counter.pulled > c.most ? "took " + counter.pulled + ", past the " + c.most + " the bounds leave it" : "took " + counter.pulled + (gate !== undefined ? " (run took " + gate.took + ")" : "")
    }
    if (c.op === "open") { gate.open(); return "opened" }
    for (let i = c.at; i < c.at + c.n; i++) { const v = yield* next; if (v !== i) return "element " + (i - c.at) + " of the output is " + v + ", not " + i }
    return "in order"
  })
}))).pipe(Layer.provide(ShemProvider.remote({ actors: [Echo, Relay, Feeder], functions: [Take] })))
const hosted = host({ actors: [echo, relay, feeder], functions: Layer.mergeAll(drive, take) })
export class ShemActor extends hosted.ShemActor {}
// (\`/ibhttp\`: a client over HTTP to \`/fn/ibtake\`, its body made here, each line made as the handler reads it; answers
// "took <n>" once the body was read at least \`at\` lines and then no more across 100 macrotasks (at once past \`most\`),
// then opens the run's gate and reads 60 elements, answering "in order" or what came instead)
export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname !== "/ibhttp") return hosted.worker.fetch(request, env, ctx)
    const at = Number(url.searchParams.get("at")), most = Number(url.searchParams.get("most")), stop = url.searchParams.get("stop") === "1"
    const gate = freshGate()
    const gone = new AbortController()
    const encoder = new TextEncoder()
    let pulled = 0
    const body = new ReadableStream({
      pull: (c) => { c.enqueue(encoder.encode(JSON.stringify({ element: item(pulled++) }) + "\\n")) }
    }, { highWaterMark: 0 })
    const response = await hosted.worker.fetch(new Request("https://shem/fn/ibtake", { method: "POST", body, duplex: "half", headers: { "content-type": "application/x-ndjson" }, signal: gone.signal }), env, ctx)
    const reader = response.body.getReader()
    const decoder = new TextDecoder()
    let buffer = ""
    const line = async () => {
      for (;;) {
        const i = buffer.indexOf("\\n")
        if (i >= 0) { const l = buffer.slice(0, i); buffer = buffer.slice(i + 1); return JSON.parse(l) }
        const { value, done } = await reader.read()
        if (done) throw new Error("the call ended: " + buffer)
        buffer += decoder.decode(value, { stream: true })
      }
    }
    const tick = () => new Promise((r) => setTimeout(r, 0))
    const said = []
    try {
      const first = await line()
      if (typeof first.element !== "string" || indexOf(first.element) !== 0) return new Response("the first element is " + JSON.stringify(first).slice(0, 80))
      while (pulled < at && pulled <= most) await tick()
      for (let still = 0; still < 100 && pulled <= most; still++) { const before = pulled; await tick(); if (pulled !== before) still = 0 }
      if (pulled > most) return new Response("the body was read " + pulled + " lines, past the " + most + " the bounds leave it")
      said.push("took " + pulled + " (run took " + gate.took + ")")
      if (stop) {
        // (its client goes away with elements its run has not taken: the run is interrupted, not left waiting behind them)
        gone.abort()
        for (let i = 0; i < 30_000 && !gate.interrupted; i++) await new Promise((r) => setTimeout(r, 1))
        return new Response(said.join("; ") + (gate.interrupted ? "; its run interrupted" : "; its run not interrupted within 30 s"))
      }
      gate.open()
      for (let i = 1; i <= 60; i++) { const l = await line(); if (typeof l.element !== "string" || indexOf(l.element) !== i) return new Response(said.join("; ") + "; element " + i + " is " + JSON.stringify(l).slice(0, 80)) }
      said.push("then 60 in order")
      return new Response(said.join("; "))
    } finally { void reader.cancel().catch(() => {}) }
  }
}
`
const dir = tempDir(join(tmpdir(), "shem-cf-ib-"))
const out = join(dir, "worker.mjs")
await build({
  stdin: { contents: source, resolveDir: process.env.SHEM_INPUT_BOUND_SRC ?? new URL("../src", import.meta.url).pathname, loader: "ts" },
  bundle: true, format: "esm", platform: "neutral", mainFields: ["module", "main"], target: "es2022",
  outfile: out, external: ["cloudflare:*"], logLevel: "error"
})
const miniflare = (flags) => new Miniflare({
  modules: true, scriptPath: out, modulesRoot: dir, compatibilityDate: "2026-08-01", compatibilityFlags: ["nodejs_compat", ...flags],
  durableObjects: { SHEM: "ShemActor" }, ...(process.env.IB_DEBUG ? { log: new Log(LogLevel.DEBUG) } : {})
})
const mf = miniflare(["enable_request_signal"])
/** (IBCF5's: without the request-signal flag) */
const unsignalled = miniflare([])
let failed = false
const opened = new Set()
const closeOpened = () => { for (const close of opened) { try { close() } catch {} } opened.clear() }
/** `p`, failing with `what` once `ms` have passed: every wait here ends, and a hang reads as a failure. */
const within = (ms, what, p) => {
  let timer
  return Promise.race([p, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what}: not within ${ms / 1000} s`)), ms) })]).finally(() => clearTimeout(timer))
}
const check = async (name, f) => {
  if (process.env.IB_ONLY !== undefined && !name.startsWith(process.env.IB_ONLY)) return
  try { console.log(`ok - ${name} (${await within(120_000, name, f())})`) }
  catch (e) { failed = true; console.log(`not ok - ${name}\n  ${String(e?.stack ?? e?.message ?? e).split("\n").slice(0, 30).join("\n  ")}`) }
  finally { closeOpened() }
}
/** A caller opened (`mode`, on the actor `name`), its commands its call's request body (NDJSON), each answered with a
 *  line. */
const open = async (mode, name) => {
  const encoder = new TextEncoder()
  let feed
  const gone = new AbortController()
  const body = new ReadableStream({ start: (c) => { feed = c } })
  feed.enqueue(encoder.encode(JSON.stringify({ argument: { mode, name } }) + "\n"))
  const response = await mf.dispatchFetch("http://shem/fn/ibdrivecf", { method: "POST", body, duplex: "half", headers: { "content-type": "application/x-ndjson" }, signal: gone.signal })
  assert.equal(response.status, 200)
  const reader = response.body.getReader()
  opened.add(() => { try { feed.close() } catch {} void reader.cancel().catch(() => {}); gone.abort() })
  const decoder = new TextDecoder()
  let buffer = ""
  const line = async () => {
    for (;;) {
      const i = buffer.indexOf("\n")
      if (i >= 0) { const l = buffer.slice(0, i); buffer = buffer.slice(i + 1); return JSON.parse(l) }
      const { value, done } = await reader.read()
      if (done) throw new Error(`the call ended: ${buffer}`)
      buffer += decoder.decode(value, { stream: true })
    }
  }
  return async (c) => {
    feed.enqueue(encoder.encode(JSON.stringify({ element: { at: 0, most: 0, n: 0, ...c } }) + "\n"))
    const l = await line()
    if (l.element === undefined) throw new Error(`the caller answered ${JSON.stringify(l)}`)
    return l.element
  }
}
/** The caller took within [`at`, `most`], then let go (`gate`: a run's opened), every element after comes in order. */
const bounded = async (mode, name, at, most, gate) => {
  const cmd = await open(mode, name)
  const took = await cmd({ op: "took", at, most })
  assert.match(took, /^took \d+( \(run took 1\))?$/, took)
  if (gate) assert.equal(await cmd({ op: "open" }), "opened")
  const after = 60
  assert.equal(await cmd({ op: "order", at: 0, n: after }), "in order")
  return `${took}; then ${after} in order`
}
const saved = console.error
try {
  if (!process.env.IB_DEBUG) console.error = () => {}
  await check("IBCF1 a caller in Effect code to an echoing actor, reading the first only, takes 17 or 18 elements of 1,000,000 characters (8 output held, 8 input behind the waiting turn)", () => bounded("echo", "one", 17, 18, false))
  await check("IBCF2 through an actor relaying to an echoing actor, every stream between them holds 8 both ways: 33 or 34", () => bounded("relay", "two", 33, 34, false))
  await check("IBCF3 through an actor feeding a function run that takes one and holds back: the run's input holds 8 untaken, the actor's 8: 17 or 18", () => bounded("feed", "three", 17, 18, true))
  await check("IBCF4 a client over HTTP to a function the Worker serves, whose run takes one and holds back: its body is read 10 to 26 lines (the run's object answers an element once taken)", async () => {
    const r = await mf.dispatchFetch("http://shem/ibhttp?at=10&most=26", { method: "POST" })
    const text = await r.text()
    assert.match(text, /^took \d+ \(run took 1\); then 60 in order$/, text)
    return text
  })
  await check("IBCF5 that client going away while its run holds elements untaken interrupts the run, without the request-signal flag: its interruption waits only for its elements to be stored, not taken", async () => {
    const r = await unsignalled.dispatchFetch("http://shem/ibhttp?at=10&most=26&stop=1", { method: "POST" })
    const text = await r.text()
    assert.match(text, /^took \d+ \(run took 1\); its run interrupted$/, text)
    return text
  })
} finally {
  console.error = saved
  closeOpened()
  for (const m of [mf, unsignalled]) { try { await within(60_000, "Miniflare's dispose", m.dispose()) } catch (e) { failed = true; console.log(`not ok - teardown\n  ${e?.message ?? e}`) } }
}
if (failed) process.exit(1)
