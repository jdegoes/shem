// A caller is let go by one rule with one number on Golem, as on every provider (shem/internal/bounds.ts): at once
// where Golem tells (it ends the router of a client gone, or the caller is done with its call), otherwise once its
// lease, renewed by each poll or touch of its call's inbox, has gone unrenewed for 10 s (`CALLER_LEASE`): then its
// call is fenced, a running one interrupted (its caller, if it comes back, hears interruption), an ended one kept
// 15 minutes (`END_KEPT`) for a caller that was only stalled. A caller stalled for less keeps its call.
//
// - LS-1: over HTTP, a router that stalls 20 s (polling and touching nothing once a poll has given it elements: the traced-only
//   `x-shem-test-stall`) while its call runs: its inbox, asked itself (`held`, as a look now finds it), shows the call
//   unfenced a second before its lease lapses and fenced as of the lapse (keptUntil - END_KEPT exactly its last poll +
//   CALLER_LEASE) at it; and after the stall the router hears interruption. The fence is lazy, applied by the look
//   that finds the lease lapsed (a poll, a take, a writer's `lease`), as of the lapse; before, the check waited for
//   such a look within SLACK, and a writer's backed-off watch (src/watch-pace.ts: 0.5, 1, 2, 4, 8 s) could come only
//   after the router's own poll freed the slot (runs fl8, lt1-1). Live mutant `fence-late` (fenced as of the look):
//   "fenced as of";
// - LS-2: one that stalls 5 s keeps its call: it is never fenced, and the call goes on;
// - LS-3: one that stalls 12 s after its call has ended (its last elements and its end unread) has the call fenced
//   and kept 15 minutes, and after the stall reads every element and the end;
// - LS-4: a caller in a function's worker (`hbreader`) that vanishes (nothing of it runs, no finalizer, nothing
//   tells: its worker busy in its own code for 25 s, `spin`) has its call fenced 10 s after its last poll, and the
//   actor's turn that waited on it for room goes on;
// - LS-5: one whose worker is busy 5 s keeps its call: the turn that waited is applied once it reads.
// (A worker's stall is its own code's, not `golem agent interrupt`: an interrupted worker is resumed by Golem when
// anything awaits it, as it was within 0.1 s while the router awaited its run, and then polls again; LS-4 and LS-5
// interrupted it, and failed then: never fenced, and the resume refused as the agent was running. Busy in its own code,
// it is stalled however it was sent.)
// - LS-6: one whose worker stalls past its lease (busy in its own code: interrupting its agent does not stall it, as
//   its router's awaited `run`, retried by Golem, resumes it within 0.1 s) while a call that does not stream is in
//   flight (`gate.wait`, parked) hears interruption once it goes on, and the call is interrupted: never a hang.
//   Before, it waited for good: such a call's end came only by its promise, which the fence does not complete (the
//   inbox held the fence's end, and the caller's takes only renewed its lease), ticket 32's server log, 2026-12-16.
// - LS-7: the same for a call that streams (`hbtap.pour`, an element read, two more held): the caller reads what it
//   had, then hears interruption. Before, it waited for good too: its end, also by its promise only.
// - LS-6 also: once its run ends, the stalled worker's invocation finishes (its oplog's `AgentInvocationFinished`
//   within FINISHED): its fenced call's end came by the fence, so nothing completed the call's promise, which the
//   worker awaited beside its polls; Golem 1.6.4 finishes no invocation while an await it started is pending (G52),
//   and the worker completes its own (`awaitOwn`, src/shem-golem.ts). Mutant `own-promises-kept`: it stays Suspended.
//
// Before, Golem let a caller go only once Golem had ended its router (a router it still ran was never taken for
// gone, however long it went without polling), and a caller in a worker was never watched: LS-1 and LS-4 failed
// (nothing fenced within the bound), and LS-3 (no end kept: nothing fenced).
//
// Handshakes, not times: the call's inbox says when its caller last polled and when the call was fenced (`held`), and
// the times checked are between those two, as Golem's agents saw them; the actor says it keeps a wire waiting
// (`waiting`); a tally says a turn was applied.
//   node scripts/leases.mjs <run> [<check>,...]   (HB_TRACE=1: each step said)
// Prints `ok - <name>` or `not ok - <name>: ...` for each; exits non-zero on any failure.
import { poolOrder } from "./pool-slots.mjs"
import { need } from "./env.mjs"
import { items } from "./oplog-items.mjs"
import { execFile } from "node:child_process"
import { request as httpRequest } from "node:http"
import { Effect, Exit, Layer, Queue, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Http, ShemProvider } from "shem"
import { CALLER_LEASE, CALLER_RENEW, END_KEPT } from "shem/provider"

const run = Number(process.argv[2]) * 10 + 5
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const FINISHED = 15_000
const http = need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")
const base = `${http}/shem`
const HbTally = Actor.define("hbtally", { make: { name: Schema.String }, methods: { add: { argument: { by: Schema.Number } }, total: { result: Schema.Number } } })
const HbTap = Actor.define("hbtap", { make: { run: Schema.Number }, methods: {
  pour: { argument: { name: Schema.String, first: Schema.Number, size: Schema.Number }, receives: Schema.Struct({ count: Schema.Number, size: Schema.Number }), emits: Schema.String, result: Schema.Number },
  ping: { result: Schema.String } } })
const HbReader = Fn.define("hbreader", { receives: Schema.String, emits: Schema.String, result: Schema.Number })
const HbNote = Actor.define("hbnote", { make: { name: Schema.String }, methods: { set: { argument: { text: Schema.String } }, get: { result: Schema.String } } })
const HbGate = Actor.define("gate", { make: { run: Schema.Number }, methods: { open: { result: Schema.Number }, parked: { result: Schema.Array(Schema.String) } } })
const env = ShemProvider.remote({ actors: [HbTally, HbTap, HbNote, HbGate], functions: [HbReader] }).pipe(Layer.provideMerge(Http.provider(base)))
/** How much later than the lease a fence may come, on a server running nothing else. A call's writer (the actor
 *  answering it, or a function's worker) watches its reader (Invariant Q): every `ROUTER_SWEEP` (0.5 s) it reads the
 *  reader's agent, and every `LEASE_EVERY` (3) looks it reads the lease from the call's inbox (`lease`), which fences
 *  the call if its caller's last poll was `CALLER_LEASE` or more before, as of the lapse. An actor looks from its own
 *  timers (`~watch`, brought by its wakers, scripts/timer-prompt.mjs's bound), a worker from a fiber of its run: on a
 *  server running nothing else a lease is looked at about every 1.5 s. Before, a single call's inbox looked at its
 *  caller by a `check` it scheduled 1.5 s after its last, which Golem's scheduler ran at its next round (it sleeps 2 s),
 *  and a pool inbox's watch swept every 0.5 s. It is no bound under load, where each look also waits for the server:
 *  sharing a server with nine other checks (2026-12-14, Golem 1.6.4), LS-1's inbox's checks ran 2.3 s to 3.1 s apart
 *  (21.745, 24.670, 27.423, 30.169, 32.485 in Golem's DEBUG log), so none was judged as of a time between the lease's
 *  lapse (29.27) and the router's next poll (31.28): the call was never fenced (a poll after the lease has lapsed now
 *  fences it, as of the lapse: LS-1 passed at a load of 73 on 32 cores); in a run under more load LS-3's call was
 *  fenced 12,715 ms, and LS-4's 14,606 ms, after their caller's last poll. So LS-3 and LS-4 claim the bound (LS-1
 *  asks the inbox itself at the lapse, no writer's look waited for)
 *  for a server running nothing else (npm test runs them one at a time; a parallel layout must run them alone on
 *  their server). That a caller is never fenced before its lease has lapsed (LS-2, LS-5) holds under any load: each
 *  judgment is as of a time its caller's earlier polls precede. */
const SLACK = 2_500

let failed = false
const only = process.argv[3]?.split(",")
const check = async (name, body) => {
  if (only !== undefined && !only.some((o) => name.startsWith(`${o} `))) return
  const exit = await Effect.runPromiseExit(Effect.timeout(Effect.provide(body, env), "180 seconds"))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}`)
  else { failed = true; console.log(`not ok - ${name}: ${String(exit.cause).split("\n").slice(0, 6).join(" ")}`) }
}
const assert = (ok, why) => ok ? Effect.void : Effect.die(new Error(why))
const step = (what) => process.env.HB_TRACE ? Effect.sync(() => console.log(`# ${new Date().toISOString()} ${what}`)) : Effect.void
const sleep = (ms) => Effect.promise(() => new Promise((r) => setTimeout(r, ms)))
/** Sleeps until the clock reads `t` (ms since the epoch; the server's agents read the same host clock). */
const untilTime = (t) => sleep(Math.max(0, t - Date.now()))
/** LS-1's stall: long past the lease (10 s), so that the check's own reads at the lapse (each a `golem agent invoke`,
 *  about 0.1 s alone, seconds under load) come before the router polls again and frees its slot (run lt1-1: 12 s left
 *  2 s, and the slot was gone at the read). */
const LS1_STALL = 20_000
/** A Golem CLI command, its output. */
const golem = (...args) => Effect.callback((resume) => {
  execFile("golem", args, { encoding: "utf8", maxBuffer: 1 << 24 }, (e, out, err) => {
    resume(e ? Effect.die(new Error(`golem ${args.join(" ")}: ${String(err || e).replace(/\s+/g, " ").slice(-400)}`)) : Effect.succeed(out))
  })
})
/** A method of a Shem agent, through Golem's CLI, its result as JSON. */
const invoke = (agent, ...args) => Effect.map(golem("agent", "invoke", "-L", "--format", "json", agent, ...args), (out) => {
  const line = out.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  if (line === undefined) throw new Error(`${agent} ${args.join(" ")}: ${out.slice(-400)}`)
  return JSON.parse(JSON.parse(line).resultJson.value.value)
})
const tap = `ShemHbtap(${JSON.stringify(`arg:${JSON.stringify({ run })}`)})`
const waiting = invoke(tap, "waiting")
const total = (name) => Actor.client(HbTally)({ name }).total()
const named = (what) => `${what}-${run}`
const applied = (name, n) => Effect.gen(function* () {
  yield* step(`applied ${name} ${n}`)
  for (;;) { const t = yield* total(name); if (t === n) return; yield* assert(t < n, `${t} answered, past ${n}`) }
})
/** What a call's inbox says of it (`held`): when its caller last polled, and, once fenced, until when it is kept. */
const heldOf = (inbox, call) => invoke(`ShemInbox(${JSON.stringify(inbox)})`, "held", JSON.stringify(call))
/** The same for a call whose pool inbox is not named (a caller in a worker): the pool inboxes probed in its reader's
 *  order, the one holding its slot kept (decision 591); null once no slot holds it. */
const heldOfCall = (() => {
  const found = new Map()
  return (call) => Effect.gen(function* () {
    if (found.has(call)) return yield* heldOf(found.get(call), call)
    for (const a of poolOrder(call)) {
      const inbox = /^ShemInbox\("(.*)"\)$/.exec(a)[1]
      const h = yield* heldOf(inbox, call)
      if (h !== null) { found.set(call, inbox); return h }
    }
    return null
  })
})()
/** Looks at a call's inbox (none named: found by `heldOfCall`) until the call is fenced (or `until` passes, or the call is gone): its `held` then. */
const fencedBy = (inbox, call, until) => Effect.gen(function* () {
  for (;;) {
    const h = yield* (inbox === undefined ? heldOfCall(call) : heldOf(inbox, call))
    yield* step(`held ${JSON.stringify(h)}`)
    if (h === null || h.keptUntil !== undefined || Date.now() > until) return h
  }
})
/** The fence came `CALLER_LEASE` after the caller's last poll before it, give or take the watch's pace. */
const fencedInTime = (h) => Effect.gen(function* () {
  yield* assert(h !== null && h.keptUntil !== undefined, `not fenced (by the bound for a server running nothing else: SLACK): ${JSON.stringify(h)}`)
  // (judged by its caller's last poll before the fence: one in flight then may land after it)
  const after = h.keptUntil - END_KEPT - h.polledBefore
  yield* step(`fenced ${after} ms after the last poll`)
  yield* assert(after >= CALLER_LEASE && after <= CALLER_LEASE + SLACK, `fenced ${after} ms after its caller's last poll, not ${CALLER_LEASE} to ${CALLER_LEASE + SLACK} (a bound for a server running nothing else: SLACK)`)
})
/** A router's call and its inbox (a slot of a pool inbox, decision 591: the pool inbox, and the call's handle, which
 *  `held` reads its slot by), from the trace the router sends with its answer. */
const traced = (headers) => {
  const steps = JSON.parse(headers["x-shem-trace"] ?? "[]")
  for (const [s] of steps) {
    const sent = /invoke: sent \((\S+), in (pool-3-\d+)~[^~]+~\d+~\d+~\S+\)/.exec(s)
    if (sent) return { call: sent[1], inbox: sent[2] }
  }
  throw new Error(`no call in the trace: ${headers["x-shem-trace"]}`)
}

/** `hbtap.pour` over HTTP, its router stalling `stall` ms: the request's body stays open for elements to send; each
 *  answer line is kept as it comes. */
const pour = (name, stall) => Effect.gen(function* () {
  const u = new URL(`${base}/hbtap/${encodeURIComponent(`arg:${JSON.stringify({ run })}`)}/pour`)
  const req = httpRequest({ host: u.hostname, port: Number(u.port || 80), method: "POST", path: u.pathname, headers: { "content-type": "application/x-ndjson", "x-shem-test-stall": String(stall) } })
  yield* Effect.addFinalizer(() => Effect.sync(() => { req.destroy() }))
  const lines = []
  let buffered = "", response
  const answered = new Promise((resolve, reject) => {
    req.on("response", (r) => {
      response = r
      r.setEncoding("utf8")
      r.on("data", (d) => { buffered += d; let nl; while ((nl = buffered.indexOf("\n")) >= 0) { lines.push(JSON.parse(buffered.slice(0, nl))); buffered = buffered.slice(nl + 1) } })
      resolve(r)
    })
    req.on("error", reject)
  })
  req.write(JSON.stringify({ argument: { name, first: 1, size: 10 } }) + "\n")
  yield* Effect.promise(() => answered)
  /** The answer's lines once there are `n` (or `ms` has passed). */
  const lineCount = (n, ms) => Effect.gen(function* () {
    const until = Date.now() + ms
    while (lines.length < n && Date.now() < until) yield* sleep(50)
    return lines.length >= n
  })
  return { req, lines, lineCount, ...traced(response.headers) }
})

await check("LS-1 a router that stalls 20 s while its call runs has the call fenced as of 10 s after its last poll, then hears interruption", Effect.scoped(Effect.gen(function* () {
  const p = yield* pour(named("stall20"), LS1_STALL)
  yield* assert(yield* p.lineCount(1, 30_000), "no first element")
  // (its last poll, the one that gave it the element: the router polls nothing more for LS1_STALL)
  const h0 = yield* heldOf(p.inbox, p.call)
  yield* assert(h0 !== null && h0.keptUntil === undefined, `the call is not held, or fenced at once: ${JSON.stringify(h0)}`)
  const last = h0.lastPoll
  // (the law asked of the inbox itself, by its own judgment as a look now finds it (`held`): never a writer's look,
  // whose pace is the watch's, so the check does not depend on when one comes)
  yield* untilTime(last + CALLER_LEASE - 1_000)
  const before = yield* heldOf(p.inbox, p.call)
  yield* step(`held a second before the lease's end ${JSON.stringify(before)}`)
  yield* assert(before !== null && before.lastPoll === last, `HARNESS: the router polled again during its stall, or its slot is gone: ${JSON.stringify(before)}`)
  yield* assert(before.keptUntil === undefined, `fenced before its lease lapsed: ${JSON.stringify(before)}`)
  yield* untilTime(last + CALLER_LEASE)
  const h = yield* heldOf(p.inbox, p.call)
  yield* step(`held at the lease's end ${JSON.stringify(h)}`)
  yield* assert(h !== null, `HARNESS: the slot is gone before the router's stall (${LS1_STALL} ms) ended: ${JSON.stringify(h)}`)
  yield* assert(h.keptUntil !== undefined, `not fenced once its lease lapsed: ${JSON.stringify(h)}`)
  yield* assert(h.polledBefore === last && h.keptUntil - END_KEPT === last + CALLER_LEASE, `fenced as of ${h.keptUntil - END_KEPT - last} ms after its caller's last poll (${h.polledBefore === last ? "that poll" : `polledBefore ${h.polledBefore}, not ${last}`}), not as of the lapse, ${CALLER_LEASE} ms: ${JSON.stringify(h)}`)
  yield* assert(h.interrupted === true, `a running call fenced is interrupted: ${JSON.stringify(h)}`)
  // (after its stall, the router hears interruption)
  yield* assert(yield* p.lineCount(2, LS1_STALL + 20_000), `nothing after the stall: ${JSON.stringify(p.lines)}`)
  yield* assert(JSON.stringify(p.lines[1]) === JSON.stringify({ interrupted: true }), `after the stall: ${JSON.stringify(p.lines[1])}`)
})))
await check("LS-2 a router that stalls 5 s keeps its call", Effect.scoped(Effect.gen(function* () {
  const p = yield* pour(named("stall5"), 5_000)
  yield* assert(yield* p.lineCount(1, 30_000), "no first element")
  const first = yield* heldOf(p.inbox, p.call)
  // (looked at until the router polls again after its stall: never fenced meanwhile)
  for (;;) {
    const h = yield* heldOf(p.inbox, p.call)
    yield* step(`held ${JSON.stringify(h)}`)
    yield* assert(h !== null && h.keptUntil === undefined, `fenced while stalled 5 s: ${JSON.stringify(h)}`)
    if (h.lastPoll >= first.lastPoll + 4_500) break
  }
  p.req.write(JSON.stringify({ element: { count: 1, size: 10 } }) + "\n")
  yield* assert(yield* p.lineCount(2, 30_000), `the call did not go on: ${JSON.stringify(p.lines)}`)
  yield* assert(typeof p.lines[1].element === "string", `the call went on: ${JSON.stringify(p.lines[1])}`)
})))
await check("LS-3 a router that stalls 12 s after its call ended has the call fenced and kept 15 minutes, then reads all of it", Effect.scoped(Effect.gen(function* () {
  const N = 3, SIZE = 600_000
  const abort = new AbortController()
  yield* Effect.addFinalizer(() => Effect.sync(() => abort.abort()))
  const r = yield* Effect.promise(() => fetch(`${base}/hbtap/${encodeURIComponent(`arg:${JSON.stringify({ run })}`)}/burst`, {
    method: "POST", body: JSON.stringify({ n: N, size: SIZE }), headers: { accept: "application/x-ndjson", "x-shem-test-stall": "12000" }, signal: abort.signal }))
  yield* assert(r.status === 200, `answered ${r.status}`)
  const { call, inbox } = traced(Object.fromEntries(r.headers))
  const text = Effect.promise(() => r.text())
  const h = yield* fencedBy(inbox, call, Date.now() + 25_000)
  yield* fencedInTime(h)
  yield* assert(h.interrupted === false && h.ended === true, `an ended call fenced keeps its end: ${JSON.stringify(h)}`)
  const lines = (yield* text).trim().split("\n").map((l) => JSON.parse(l))
  const elements = lines.filter((o) => "element" in o).map((o) => o.element)
  yield* assert(elements.length === N && elements.every((e, i) => e.length === SIZE && e.startsWith(`${i}:`)), `${elements.length} elements of ${N}`)
  yield* assert(JSON.stringify(lines.at(-1)) === JSON.stringify({ result: N }), `the end: ${JSON.stringify(lines.at(-1))}`)
})))

/** `hbreader` opened in `scope`: each command sent, and its answer read. */
const reader = (scope) => Effect.gen(function* () {
  const q = yield* Queue.unbounded()
  const pull = yield* Ch.toTransform(Fn.client(HbReader)())(Queue.take(q), scope)
  const cmd = (c) => Effect.andThen(step(JSON.stringify(c)), Effect.andThen(Queue.offer(q, JSON.stringify(c)), pull))
  return {
    whoami: (name) => cmd({ op: "whoami", name }),
    open: (name, first, size) => cmd({ op: "open", run, name, first, size }),
    read: (n = 1) => cmd({ op: "read", n }),
    send: (count, size) => cmd({ op: "send", count, size }),
    gate: () => cmd({ op: "gate", run }),
    gated: () => cmd({ op: "gated" }),
    spin: (ms) => cmd({ op: "spin", ms }),
    tryread: (n) => cmd({ op: "tryread", n }),
    // (the run's end: its pull then ends, done)
    end: () => Effect.exit(cmd({ op: "end" }))
  }
})
/** `hbreader` holding 10,000 of a pour unread, the turn after them waiting on it for room: its worker, and the call. */
const waitingOnWorker = (name) => Effect.gen(function* () {
  const s = yield* reader(yield* Effect.scope)
  yield* s.whoami(name)
  const worker = yield* Actor.client(HbNote)({ name }).get()
  yield* s.open(name, 10_001, 1)
  yield* s.read()
  yield* applied(name, 10_001)
  yield* s.send(1, 1)
  let w
  for (;;) { w = yield* waiting; if (w.parked > 0) break }
  yield* assert(w.calls.length === 1, `one call waited on: ${JSON.stringify(w)}`)
  return { s, worker, call: w.calls[0] }
})
await check("LS-4 a caller in a worker that vanishes has its call fenced 10 s after its last poll, and the turn that waited on it goes on", Effect.scoped(Effect.gen(function* () {
  const name = named("vanish")
  const { s, call } = yield* waitingOnWorker(name)
  // (the worker gone for the check: busy in its own code past the fence and the turn after it, so nothing of it polls)
  yield* step("the worker busy 25 s")
  yield* Effect.forkScoped(s.spin(25_000))
  const h = yield* fencedBy(undefined, call, Date.now() + 25_000)
  yield* fencedInTime(h)
  yield* assert(h.interrupted === true, `a running call fenced is interrupted: ${JSON.stringify(h)}`)
  for (;;) { if ((yield* waiting).parked === 0) break }
  yield* assert((yield* total(name)) === 10_001, "the wire that waited is not applied to the fenced call")
})))
await check("LS-5 a caller in a worker stalled 5 s (busy in its own code) keeps its call", Effect.scoped(Effect.gen(function* () {
  const name = named("pause")
  const { s, call } = yield* waitingOnWorker(name)
  const before = yield* heldOfCall(call)
  // (no slot found for the call is said at once, naming it: never a read of null's lastPoll)
  yield* assert(before !== null, `the call ${call} holds no slot in its pool inboxes (${poolOrder(call).join(", ")}) while it waits`)
  const spun = yield* s.spin(5_000)
  yield* assert(Number(spun.split(" ")[1]) >= 5_000, `the worker was busy only ${spun}`)
  // (looked at until the caller polls again: never fenced meanwhile)
  for (;;) {
    const h = yield* heldOfCall(call)
    yield* step(`held ${JSON.stringify(h)}`)
    yield* assert(h !== null && h.keptUntil === undefined, `fenced while stalled 5 s: ${JSON.stringify(h)}`)
    if (h.lastPoll > before.lastPoll + 4_500) break
  }
  yield* s.read()
  yield* applied(name, 10_002)
})))
await check("LS-6 a caller in a worker stalled past its lease while a call that does not stream is in flight hears interruption once it resumes", Effect.scoped(Effect.gen(function* () {
  const s = yield* reader(yield* Effect.scope)
  const g = Actor.client(HbGate)({ run })
  yield* s.gate()
  // (the call parked, and its caller's lease begun: its inbox, the call's handle, watched by a take)
  let call
  for (;;) { const p = yield* g.parked(); if (p.length > 0) { call = p[0]; break } }
  for (;;) { const h = yield* heldOfCall(call); yield* step(`held ${JSON.stringify(h)}`); if (h !== null && h.lastPoll > 0) break }
  // (the stall itself, what is checked: the worker busy in its own code past the lease, which its last touch, at most
  // `CALLER_RENEW` before, renewed; no fiber of it runs meanwhile, so nothing touches)
  const spun = yield* s.spin(CALLER_LEASE + CALLER_RENEW + 2_000)
  yield* step(spun)
  yield* assert(Number(spun.split(" ")[1]) >= CALLER_LEASE + CALLER_RENEW, `the worker was busy only ${spun}`)
  const t = Date.now()
  const got = yield* Effect.timeoutOrElse(s.gated(), { duration: "30 seconds", orElse: () => Effect.die(new Error("no end heard within 30 s of the stall: the caller hangs")) })
  yield* step(`heard ${got} ${Date.now() - t} ms after the stall`)
  yield* assert(got === "interrupted", `the call ended ${got}, not interrupted`)
  const h = yield* heldOfCall(call)
  yield* assert(h !== null && h.keptUntil !== undefined && h.interrupted === true, `the call was not fenced as running: ${JSON.stringify(h)}`)
  // (the fence interrupts the call: the actor's wait ends, by the inbox's next look)
  const until = Date.now() + 30_000
  for (;;) { const p = yield* g.parked(); if (!p.includes(call)) break; yield* assert(Date.now() < until, `the gate's wait still parked 30 s after the end was heard`) }
  // (the worker's run ended: its invocation finishes, though nothing completed its fenced call's promise, G52)
  const name = named("lapse-await")
  yield* s.whoami(name)
  const worker = String(yield* Actor.client(HbNote)({ name }).get())
  const agent = worker.includes("/") ? worker.slice(worker.indexOf("/") + 1) : worker
  const comp = yield* Effect.promise(() => new Promise((resolve) => execFile("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], (e, out) => resolve(e ? `unknown (${e.message.split("\n")[0]})` : JSON.parse(out.slice(out.indexOf("{"))).componentId))))
  const ended = Date.now()
  yield* s.end()
  const finished = () => Effect.promise(async () => {
    const page = async (from) => { const r = await fetch(`${api}/v1/components/${comp}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${from}`, { headers: auth, signal: AbortSignal.timeout(10_000) }); return r.status === 200 ? await r.json() : { status: r.status } }
    const all = []
    for (let j = await page(1); ; j = await page(j.next.nextOplogIndex)) {
      if (j.status !== undefined) return `unread (HTTP ${j.status}, component ${comp}, agent ${agent})`
      all.push(...items(j.entries))
      if (!j.next || (j.entries ?? []).length === 0) break
    }
    return all.some((e) => e.entry.type === "AgentInvocationFinished" && Date.parse(e.entry.timestamp) >= ended) ? "finished" : "not finished"
  })
  let state = yield* finished()
  while (state !== "finished" && Date.now() - ended < FINISHED) { yield* Effect.sleep("500 millis"); state = yield* finished() }
  yield* step(`the worker ${agent}'s invocation ${state} ${Date.now() - ended} ms after its run's end`)
  yield* assert(state === "finished", `the worker ${agent}'s invocation ${state} ${FINISHED} ms after its run ended (a fenced call's promise left pending keeps it from finishing, G52)`)
})))
await check("LS-7 a caller in a worker stalled past its lease while a call that streams is in flight hears interruption once it resumes", Effect.scoped(Effect.gen(function* () {
  const name = named("lapse-stream")
  const s = yield* reader(yield* Effect.scope)
  yield* s.open(name, 3, 1)
  // (an element read: the call's inbox has been taken, so its caller's lease has begun)
  yield* s.read()
  const spun = yield* s.spin(CALLER_LEASE + CALLER_RENEW + 2_000)
  yield* step(spun)
  yield* assert(Number(spun.split(" ")[1]) >= CALLER_LEASE + CALLER_RENEW, `the worker was busy only ${spun}`)
  const got = yield* Effect.timeoutOrElse(s.tryread(10), { duration: "30 seconds", orElse: () => Effect.die(new Error("no end heard within 30 s of the stall: the caller hangs")) })
  yield* step(`heard ${got}`)
  yield* assert(/^read \d+, then interrupted$/.test(got), `the call ended so: ${got}, not interrupted`)
})))
process.exit(failed ? 1 : 0)
