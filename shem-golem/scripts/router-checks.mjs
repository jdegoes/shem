// Calls through the ShemHttp router, as through Http.handler (tickets 2 and 3): the caller's idempotency key reaches
// the actor, a caller that goes away interrupts its invocation, a stream's elements arrive as they are emitted, and a
// method that receives is sent elements while it runs. Run by test.sh: node scripts/router-checks.mjs <run>
// Prints `ok - <name>` or `not ok - <name>: ...` for each; exits non-zero on any failure.
import { need } from "./env.mjs"
import { closeSync, openSync, readSync, statSync } from "node:fs"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Http, Idempotency, ShemProvider } from "shem"

const run = Number(process.argv[2])
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const Keyer = Actor.define("keyer", { make: { run: Schema.Number }, methods: { go: { result: Schema.String } } })
const Hangs = Actor.define("hangs", { make: { run: Schema.Number }, methods: { hang: { result: Schema.Number }, drip: { emits: Schema.Number }, open: { result: Schema.Number } } })
const Slow = Actor.define("slow", { make: { run: Schema.Number }, methods: { go: { emits: Schema.Number, result: Schema.String } } })
const env = ShemProvider.remote({ actors: [Keyer, Hangs, Slow] }).pipe(Layer.provideMerge(Http.provider(base)))
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
const go = (effect) => Effect.runPromise(effect.pipe(Effect.provide(env)))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// the key a call's function reads is derived from the invocation's key: the same for the same header, another for
// another, a fresh one with none, and never the header itself
await check("router-key", async () => {
  const k = Actor.client(Keyer)({ run })
  const keyed = (key) => go(k.go().pipe(Idempotency.withIdempotencyKey(key)))
  const a = [await keyed(`h-${run}`), await keyed(`h-${run}`), await keyed(`g-${run}`), await go(k.go()), await go(k.go())]
  const wrong = []
  if (a.some((x) => x === "failed" || x === "none" || x === `h-${run}` || x === `g-${run}`)) wrong.push(`keys read: ${JSON.stringify(a)}`)
  if (a[0] !== a[1]) wrong.push(`one header derived two keys: ${a[0]}, ${a[1]}`)
  if (new Set([a[0], a[2], a[3], a[4]]).size !== 4) wrong.push(`keys alike: ${JSON.stringify(a)}`)
  if (wrong.length > 0) throw new Error(wrong.join("; "))
})

// interrupting a call aborts its request, which interrupts the invocation (the actor hears it: no longer open); the
// router hears no disconnect of a request awaiting its answer, so its call's inbox does, within a few seconds. Each check
// has an actor of its own (its key), so a call one leaves open is not counted by the other.
// Golem can drop its interrupt of a router whose invocation it has picked up but which still waits for its permit
// ("Attempted interrupting worker which is idle" in its server log): the router then runs, sends the call and polls for
// it until Golem stops it about 60 s on, so the call stays open (README, Disconnects). The router now looks for Golem's
// cancel of its invocation in its own oplog and ends then (router-cancel); a failure still says whether Golem logged
// such a dropped interrupt while it ran.
const openAfter = async (key, ms) => { await sleep(ms); return go(Actor.client(Hangs)({ run: key }).open()) }
const logPath = process.env.SHEM_GOLEM_SERVER_LOG
const logSize = () => { try { return logPath === undefined ? 0 : statSync(logPath).size } catch { return 0 } }
/** Golem's interrupts of agents logged since `from` (a byte offset of the server log), and those it dropped as idle. */
const golemInterrupts = (from) => {
  if (logPath === undefined) return "(no server log: SHEM_GOLEM_SERVER_LOG unset)"
  const size = logSize(), fd = openSync(logPath, "r"), buffer = Buffer.alloc(Math.max(0, Math.min(size - from, 64 * 1024 * 1024)))
  readSync(fd, buffer, 0, buffer.length, from)
  closeSync(fd)
  const text = buffer.toString("utf8").replace(/\x1b\[[0-9;]*m/g, "")
  const idle = text.match(/^\s*\S+Z\s+WARN .*Attempted interrupting worker which is idle/gm) ?? []
  const interrupts = text.match(/op: "interrupt_worker"/g) ?? []
  return `Golem's server log while it ran: ${interrupts.length} interrupt_worker call(s), ${idle.length} dropped as "worker which is idle"${idle.length > 0 ? ` (${idle.map((l) => l.trim().split(/\s+/)[0]).join(", ")}: Golem's case, README, Disconnects)` : ""}`
}
await check("router-interrupt", async () => {
  const from = logSize()
  const h = Actor.client(Hangs)({ run })
  const exit = await go(Effect.exit(Effect.timeout(h.hang(), "1 second")))
  if (!Exit.isFailure(exit)) throw new Error("the call ended")
  let open = -1
  for (let i = 0; i < 15 && open !== 0; i++) open = await openAfter(run, 1000)
  if (open !== 0) throw new Error(`${open} still open 15 s after the request was aborted; ${golemInterrupts(from)}`)
})
await check("router-interrupt-stream", async () => {
  const from = logSize()
  const h = Actor.client(Hangs)({ run: run + 1 })
  const seen = []
  const exit = await go(Effect.exit(Effect.timeout(Ch.runForEach(h.drip(), (e) => Effect.sync(() => seen.push(e))), "2 seconds")))
  if (!Exit.isFailure(exit) || seen.join() !== "1") throw new Error(`the stream saw ${JSON.stringify(seen)} and ended ${exit._tag}`)
  let open = -1
  for (let i = 0; i < 15 && open !== 0; i++) open = await openAfter(run + 1, 1000)
  if (open !== 0) throw new Error(`${open} still open 15 s after the stream was dropped; ${golemInterrupts(from)}`)
})

// a router whose look finds Golem's cancel of its invocation stops its call and ends, its caller still connected. Golem
// drops its interrupt of a router whose invocation it has picked up but not started ("worker which is idle"), and that
// router ran on, its call open until Golem stopped it 60 s later; Golem's cancel of the invocation, sent with the
// interrupt, is still recorded in the router's oplog (`cancel-pending-invocation`), and the router looks for it
// (`cancelled`, README, Disconnects). Golem's race cannot be made on purpose, so the cancel is injected into the
// router's look (`x-shem-test-inject-cancel`, traced only) as Golem writes it; the control (`x-shem-test-no-cancel-look`)
// does not look, and its call stays open while its caller stays: without the look, this check fails.
const hangRaw = (key, headers, signal) => fetch(`${base}/hangs/${encodeURIComponent(`arg:{"run":${key}}`)}/hang`, { method: "POST", body: "", headers, signal })
let cancelTook
await check("router-cancel", async () => {
  const control = new AbortController()
  const kept = hangRaw(run + 3, { "x-shem-test-inject-cancel": "1000", "x-shem-test-no-cancel-look": "1" }, control.signal).catch(() => null)
  try {
    // (the control's call open first, seen: so its count below is of a call that was there)
    let opened = -1
    for (let i = 0; i < 30 && opened !== 1; i++) opened = await openAfter(run + 3, i === 0 ? 0 : 500)
    if (opened !== 1) throw new Error(`the control's call never opened (${opened})`)
    const began = Date.now()
    // (a far deadline only so that a router that never ends fails the check rather than hanging it)
    const r = await hangRaw(run + 2, { "x-shem-test-inject-cancel": "1000" }, AbortSignal.timeout(60_000))
    const text = await r.text(), took = Date.now() - began
    cancelTook = took
    if (r.status !== 409 || text !== '{"interrupted":true}') throw new Error(`the router answered ${r.status} ${text}`)
    let open = -1
    for (let i = 0; i < 15 && open !== 0; i++) open = await openAfter(run + 2, i === 0 ? 0 : 1000)
    if (open !== 0) throw new Error(`the router ended ${took} ms in, but its call was still open 15 s later`)
    // (the control, its caller still there, looked at as long again: its call still open)
    await sleep(took)
    const still = await openAfter(run + 3, 0)
    if (still !== 1) throw new Error(`the control: ${still} calls open ${2 * took} ms in, not 1 (the injected cancel ended a router that does not look?)`)
  } finally { control.abort(); await kept }
})

// the test headers are read only by a router traced (`traced()`, SHEM_GOLEM_TRACE "1" in its component's env, which
// golem.yaml gives this test app's main component only): a client cannot inject a cancel into a router that is not.
// The other component's router (/shem-other, not traced) is sent the same injected cancel: its call is still open, and
// its caller still waits, twice as long as the traced router took to end (router-cancel)
await check("router-cancel-untraced", async () => {
  if (cancelTook === undefined) throw new Error("router-cancel did not measure how long its router took")
  const other = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem-other`
  const key = encodeURIComponent(`arg:{"run":${run}}`)
  const ac = new AbortController()
  let answered
  const call = fetch(`${other}/ohang/${key}/hang`, { method: "POST", body: "", headers: { "x-shem-test-inject-cancel": "0" }, signal: ac.signal })
    .then(async (r) => { answered = `${r.status} ${await r.text()}` }, () => {})
  const openOf = async () => Number(await (await fetch(`${other}/ohang/${key}/open`, { method: "POST" })).text())
  try {
    let opened = -1
    for (let i = 0; i < 30 && opened !== 1; i++) { if (i > 0) await sleep(500); opened = await openOf() }
    if (opened !== 1) throw new Error(`its call never opened (${opened})`)
    await sleep(2 * cancelTook)
    if (answered !== undefined) throw new Error(`the router not traced answered ${answered}: it took the injected cancel`)
    const still = await openOf()
    if (still !== 1) throw new Error(`${still} calls open ${2 * cancelTook} ms in, not 1`)
  } finally { ac.abort(); await call }
})

// a stream's first element arrives before its end, three seconds later (through Http.provider, and as raw NDJSON)
await check("router-stream-live", async () => {
  const start = Date.now()
  const at = []
  const result = await go(Ch.runForEach(Actor.client(Slow)({ run }).go(), (e) => Effect.sync(() => at.push([e, Date.now() - start]))).pipe(Effect.map(() => Date.now() - start)))
  if (at.length !== 2 || at[0][0] !== 1 || at[1][0] !== 2) throw new Error(`elements ${JSON.stringify(at)}`)
  if (result - at[0][1] < 2000) throw new Error(`the first element came ${at[0][1]} ms in, the end ${result} ms in`)
})
await check("router-stream-live-ndjson", async () => {
  const start = Date.now()
  const r = await fetch(`${base}/slow/${encodeURIComponent(`arg:{"run":${run + 1}}`)}/go`, { method: "POST" })
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
  const lines = []
  let rest = ""
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    const parts = (rest + value).split("\n")
    rest = parts.pop()
    for (const p of parts) if (p !== "") lines.push([p, Date.now() - start])
  }
  const text = lines.map(([l]) => l).join("|")
  if (r.status !== 200 || text !== '{"element":1}|{"element":2}|{"result":"done"}') throw new Error(`${r.status} ${text}`)
  if (lines[2][1] - lines[0][1] < 2000) throw new Error(`the first line came ${lines[0][1]} ms in, the end ${lines[2][1]} ms in`)
})

// a method that receives: its argument and elements as an NDJSON body, sent while it runs, each answered before the
// next is sent (so the body and the response stream both ways at once)
await check("router-receives", async () => {
  const words = ["hi", "there"]
  let answered = () => {}
  let next = new Promise((r) => { answered = r })
  let sent = 0
  const body = new ReadableStream({
    async pull(c) {
      const line = (o) => c.enqueue(new TextEncoder().encode(JSON.stringify(o) + "\n"))
      if (sent === 0) { line({ argument: { prefix: ">" } }); line({ element: words[0] }); sent = 1; return }
      await next
      next = new Promise((r) => { answered = r })
      if (sent < words.length) line({ element: words[sent++] })
      else { line({ element: "." }); c.close() }
    }
  })
  const r = await fetch(`${base}/echoer/${encodeURIComponent(`arg:{"run":${run}}`)}/talk`, { method: "POST", body, duplex: "half", headers: { "content-type": "application/x-ndjson" }, signal: AbortSignal.timeout(60000) })
  const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
  const lines = []
  let rest = ""
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    const parts = (rest + value).split("\n")
    rest = parts.pop()
    for (const p of parts) if (p !== "") { lines.push(p); if (p.startsWith('{"element"')) answered() }
  }
  const text = lines.join("|")
  if (r.status !== 200 || text !== '{"element":">HI"}|{"element":">THERE"}|{"result":2}') throw new Error(`${r.status} ${text}`)
})
// Ticket 26: a call whose router caller went away, which then ends before the router notices (its end is due within
// the three seconds the router's inbox waits for a poll), leaves the actor answering: before, the actor's agent
// completed the router request's Golem promise, owned by the ephemeral router agent whose invocation had ended with its
// caller, and `complete_promise` never returned, so the agent hung for good and every later call waited behind it
await check("router-caller-gone-then-end", async () => {
  const path = `${base}/alarmrun/${encodeURIComponent(`arg:{"run":${run + 26}}`)}/ring`
  const controller = new AbortController()
  const gone = fetch(path, { method: "POST", body: JSON.stringify({ millis: 2000 }), signal: controller.signal }).catch(() => undefined)
  await sleep(700)
  controller.abort()
  await gone
  await sleep(3000)   // (the call ended at about 2 s, with no caller)
  const started = Date.now()
  const r = await fetch(path, { method: "POST", body: JSON.stringify({ millis: 100 }), signal: AbortSignal.timeout(30000) }).then(async (x) => `${x.status} ${await x.text()}`, (e) => `no answer: ${e}`)
  if (r !== '200 "rang"') throw new Error(`a later call answered ${r} after ${Date.now() - started} ms`)
  if (Date.now() - started > 10000) throw new Error(`a later call took ${Date.now() - started} ms`)
})
// a request to another component's actor makes no agent beyond one to this component's: the router reads that
// component's revision through Golem's REST API (before, it invoked a new phantom of that component's reaper, which then
// had another reaper delete it: two agents for each request, kept for ever without `cleanup`). Counted by the server's
// fresh ephemeral invocations (`ephemeral_invocation_attempt_total{disposition="known-fresh"}`: each new phantom
// invoked; the router's own request is one), the fewest over six requests of each kind, as other traffic only adds
await check("other-component-no-helper-agents", async () => {
  const fresh = async () => Number(/^ephemeral_invocation_attempt_total\{disposition="known-fresh"\} (\d+)/m
    .exec(await (await fetch(`${need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")}/metrics`, { signal: AbortSignal.timeout(10000) })).text())?.[1] ?? NaN)
  const made = async (url) => {
    const before = await fresh()
    const r = await fetch(url, { method: "POST", body: JSON.stringify({ to: 1 }), signal: AbortSignal.timeout(60000) })
    const text = await r.text()
    if (r.status !== 200 || !text.includes('"result"')) throw new Error(`${url}: ${r.status} ${text.slice(0, 200)}`)
    return (await fresh()) - before
  }
  const other = [], here = []
  for (let i = 0; i < 6; i++) {
    other.push(await made(`${base}/otick/${encodeURIComponent(`arg:{"run":"h${run}-${i}"}`)}/count`))
    here.push(await made(`${base}/ticker/${encodeURIComponent("arg:")}/count`))
  }
  if (Number.isNaN(Math.min(...other, ...here))) throw new Error("the server's metrics have no ephemeral_invocation_attempt_total")
  if (Math.min(...here) < 1) throw new Error(`a request made no fresh ephemeral invocation: ${here.join(", ")}`)
  if (Math.min(...other) !== Math.min(...here)) throw new Error(`fresh ephemeral invocations for a request to another component's actor: ${other.join(", ")}; to this component's: ${here.join(", ")}`)
})
// a router that dies (made to, traced: `x-shem-test-die`) answers 500 with a defect, as Http.handler answers one, and
// Http.provider has the call die with it; before, effect-golem failed the router's invocation and Golem answered 502
// "Raw HTTP upstream failed", nothing of Shem's in it
await check("router-defect", async () => {
  const r = await fetch(`${base}/keyer/${encodeURIComponent(`arg:{"run":${run}}`)}/go`, { method: "POST", headers: { "x-shem-test-die": "1" }, signal: AbortSignal.timeout(60000) })
  const text = await r.text()
  if (r.status !== 500 || !text.includes('"defect"')) throw new Error(`answered ${r.status}: ${text.slice(0, 200)}`)
})
process.exit(failed ? 1 : 0)
