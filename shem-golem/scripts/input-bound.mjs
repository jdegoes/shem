// What a callee holds of its caller's input, unapplied, is bounded on Golem as on every provider (ticket 111,
// `shem/internal/bounds.ts`): a sender sends an element only while the callee holds fewer than 10,000 of its elements
// and 8,000,000 characters of their JSON, unapplied (an actor: a turn handling it saved; a function run: taken). Its
// elements here are 1,000,000 characters, so a callee holds at most 7 of them (8 do not fit, src/input-meter.ts).
//
// - IB-G1: over HTTP, a client sends `ibecho.pour` G1_N = HELD + 3 = 10 elements and reads its response as it comes
//   (input measured with output drained): enough that a router without the bound holds more than HELD. Its first
//   element holds the actor's agent busy in the invocation that delivers it, as an actor whose turn waits is, until
//   the check opens its gate (traced: `x-shem-test-gate: <name>;`, src/shem-golem.ts's `deliver`, which waits for an
//   entry in the log `<name>`). Golem queues each invocation sent to the agent meanwhile (its oplog's
//   `PendingAgentInvocation`), so the actor applies nothing more and answers no `~inwait`. What the router holds
//   unapplied is read from the agent's oplog, as state (`held`): the elements it was sent (started and queued) less
//   the most any started `~inwait` answered (`n`; what the router has heard is at most that, so it holds at least
//   this). The router is parked once it holds HELD (7) with a `~inwait` queued: it may send nothing more until that is
//   answered. The check reads until then, and fails at once if it ever reads more than HELD held (a router that sends
//   without room reaches it, as the body gives all and it never asks). Then it opens the gate (records the log's
//   entry) and every element comes back, in order, none lost. Before, the router sent each as the body gave it. No
//   time window decides it: Golem's state does, read until deadlines each derived from what it waits on (`GIVE`,
//   below). (An agent interrupted cannot hold the actor: a new invocation resumes it, Golem's `agent interrupt`;
//   ibg8, 2026-12-27. A client that reads nothing holds its own request back at Golem's gateway after a few
//   elements, whatever the router does: ibg5's IB-G1 router oplog.)
// - IB-G2: a sender in a function's worker (`ibfeed`, its channel pulling each element as it may send it) sends
//   `ibecho.pour` 30 and reads one: the actor applies 8 (one read, 7 held for its caller), its 9th turn waits, and
//   7 more wait behind it with the sender's ask, so the actor parks 8 wires (`waiting`) and the sender pulls at most
//   16 (15 sent, one in hand). The check reads that state until the parked wires reach 8, failing if they or the
//   sender's pulls ever pass it; at 8 the ask is unanswered (the caller reads nothing more), so the sender may send
//   nothing more, and what it has pulled then is read. Before, it pulled all 30.
// - IB-G3: that sender to a function call, `ibslow` told to take 30 (n), which takes one element and then waits for
//   its gate (it answers once it has taken its n: "A caller sends no end of input, so a receiving callee decides
//   when it has heard enough", Shem's guide, Defining; waiting for its input's end, it never answered: ibg8,
//   2026-12-27, all 30 taken and the call then waiting on, until the check's 5 minutes passed): its input
//   slot (`slots` of its pool inbox) then holds 7 untaken (8 sent, one taken), which is the bound, so the sender
//   asks and may send nothing more until the run takes one: it pulls at most 9 (one taken, 7 held, one in hand). The
//   check reads the slot until it holds 7 untaken, failing if it or the sender's pulls ever pass that, then reads
//   the pulls, and the slot again, unchanged. Then it opens the gate: all 30 are taken, in order of their sending,
//   and the run answers 30. Before, it pulled all 30 at once.
// - IB-G4: the same over HTTP: the router sends `ibslow` at most 8 while it takes one, so its input slot holds 7
//   untaken, and the router reads from the client's body at most 9 (one taken, 7 held, one in hand), counted as it
//   reads them (traced: `x-shem-test-read-log`, src/shem-golem.ts's `readArgument`); then all 30. Before, all 30 at
//   once. No slack is needed: the law bounds what the router takes from its caller, and the count is the router's
//   own. What the client has written past that sits in the socket's and Golem's gateway's buffers, which are no
//   sender's holding (ib-g234c, 2026-12-27: the client had written 14 while the router had read 7).
//
// No time window decides IB-G2 to IB-G4 either: Golem's state does, read until a deadline derived from what it waits
// on (`STATE_BY`, below). Each check ends on the first of two states: the sender says it waits at the bound (its wait
// log, named in its first element: traced, src/shem-golem.ts's `recordWait`) with the bound held, which passes; or
// more than the bound held, which fails. The deadline only ever fails. A count alone cannot tell a sender held at the
// bound from one only slow to send: ib-mut3's `router-fn-unbounded` (the router's bound removed) still sent one
// element in about 4 s, and IB-G4 read 7 untaken and passed it (2026-12-27). (The ask itself is not state Golem keeps for a function call: its starter polls the slot.
// That one is outstanding is read from the slot's holding the bound: a sender at it may not send without one.)
//   node scripts/input-bound.mjs <run> [<check>,...]   (IB_TRACE=1: each step said)
// Prints `ok - <name>` or `not ok - <name>: ...` for each; exits non-zero on any failure.
import { need } from "./env.mjs"
import { envelope, textAnswerOf } from "./envelope.mjs"
import { execFile } from "node:child_process"
import { Effect, Exit, Fiber, Layer, Schema } from "effect"
import { Actor, Fn, Http, ShemProvider } from "shem"

const run = Number(process.argv[2]) * 100 + 77
const http = need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")
const base = `${http}/shem`
const N = 30, SIZE = 1_000_000, HELD = 7
// (IB-G1: its elements, past the bound so that a router without it holds more than HELD; and its deadlines, each three
// times (as test.sh's bounds, scripts/bounded.mjs) the longest measured time for Golem to give the router what it
// waits on, `GIVE` an element of SIZE characters (ibg5's IB-G1 router oplog: elements 10.4 s apart): the argument and
// the HELD + 1 elements it reads before it parks; all G1_N, before the end, once the gate is open)
// (ECHOED_BY, from the gate's opening to the last echo (ticket 279: the response's end before, END_BY, which only
// Golem's 300 s cut of the exchange gave, `pour` never answering; the terms were the echoes' all along), term by term, each its source (IB-G1 alone, traced, its every
// oplog, 2026-12-27, ticket 111's Log): the G1_N - HELD elements not yet sent, each its way in, GIVE; and each of the
// G1_N echoes its way back, one element of SIZE through the router to the client, the same transfer as the way in, so
// GIVE too (measured: 10 echoes in 56 s, at most 7.0 s apart, the client's receive times, while the inbox had the
// parked 7 pushed within 1.8 s of the opening, its oplog). The actor's turns, each under 0.2 s in its oplog, and the
// waker's 8 s wakes, which no element waited on, are inside those. Three runs with all four checks took 260 to 265 s,
// 26 s an echo, which no term explains: ticket 278)
const G1_N = HELD + 3, GIVE = 10_500
const PARK_BY = 3 * (HELD + 2) * GIVE, ECHOED_BY = 3 * ((G1_N - HELD) + G1_N) * GIVE
// (CALL_OVER_BY, from the client's leaving to the call's being over at the actor (ticket 279), term by term, each its
// source: Golem interrupts the router at the latest at its HTTP session's `cleanup_timeout`, 2 s by default
// (golem-worker-service's custom_api/http_session, config.rs; at once for a streamed answer, its `StreamCancel`:
// README, "Disconnects"); the actor's watch finds the router ended at its next look, within the gap in force, at most
// `WATCH_CAP` (8 s, src/watch-pace.ts), plus one metadata read and the wake-up's lateness, 1 s (decision 681, the
// allowance `interrupt-prompt` and `deploy-disconnect-prompt` hold each end to), and ends the call in that turn, the
// reader kept as gone; at the look after, one gap and allowance more, it lets the reader and its inbox go and arms no
// look (`watchReaders`; ticket 279's r1: the router seen Interrupted at 01:59:36, the actor with no reader nor timer at
// 01:59:45). The check's own polling is no term: it fails only on a state read that began past the bound)
const CALL_OVER_BY = 2_000 + 2 * (8_000 + 1_000)
// (IB-G2 to IB-G4: the deadline for the state each reads, three times (as above) the longest measured time from its
// call's being sent to that state (ibg5, 2026-12-26: IB-G2 16 pulled and 8 parked in 3 s, IB-G3 9 pulled in 1 s,
// IB-G4 9 given in 4 s), after the call's start, which Golem may take up to `FIRST_START` (src/shem-golem.ts) to make)
const STATE_MEASURED = 4_000, FIRST_START = 60_000, STATE_BY = FIRST_START + 3 * STATE_MEASURED
const HbTally = Actor.define("hbtally", { make: { name: Schema.String }, methods: { add: { argument: { by: Schema.Number } }, total: { result: Schema.Number } } })
const Gate = Actor.define("gate", { make: { run: Schema.Number }, methods: { open: { result: Schema.Number } } })
const IbFeed = Fn.define("ibfeed", { argument: { run: Schema.Number, name: Schema.String, n: Schema.Number, size: Schema.Number, to: Schema.Literals(["actor", "function"]) }, result: Schema.String })
const env = ShemProvider.remote({ actors: [HbTally, Gate], functions: [IbFeed] }).pipe(Layer.provideMerge(Http.provider(base)))

let failed = false
const only = process.argv[3]?.split(",")
const check = async (name, body, within = "300 seconds") => {
  if (only !== undefined && !only.some((o) => name.startsWith(`${o} `))) return
  const exit = await Effect.runPromiseExit(Effect.timeout(Effect.provide(body, env), within))
  if (Exit.isSuccess(exit)) console.log(`ok - ${name}${exit.value ? `: ${exit.value}` : ""}`)
  else { failed = true; console.log(`not ok - ${name}: ${String(exit.cause).split("\n").slice(0, 6).join(" ")}`) }
}
const assert = (ok, why) => ok ? Effect.void : Effect.die(new Error(why))
const step = (what) => process.env.IB_TRACE ? Effect.sync(() => console.log(`# ${new Date().toISOString()} ${what}`)) : Effect.void
/** A progress line, traced or not, each time `what`'s state changes: test.sh's progress deadline for this script
 *  (`checked input-bound 8`) counts a silence, and IB-G1 was silent 5 min (its echoes, 1 MB each, 26 s apart, ticket 278), past a
 *  third of the deadline; so each state it waits on is said as it changes, its longest silence one state's wait. */
const said = new Map()
const progress = (what, v) => Effect.sync(() => {
  const s = JSON.stringify(v)
  if (said.get(what) !== s) { said.set(what, s); console.log(`# ${new Date().toISOString()} ${what}: ${s}`) }
})
/** What a router holds unapplied of its one call to the actor agent `agent` (keyed for the check alone), read from its oplog (IB-G1): the
 *  elements sent to it (each a `deliver` of an `element` wire, started or queued) less the most a started `~inwait`
 *  answered; and whether a `~inwait` is queued. An oplog entry the CLI could not read fails the read. */
const held = (agent) => Effect.callback((resume) => {
  execFile("golem", ["agent", "oplog", "-L", "--format", "json", agent], { encoding: "utf8", maxBuffer: 1 << 30 }, (e, out, err) => {
    if (e || /Failed to read oplog entry/.test(err ?? "")) return resume(Effect.die(new Error(`golem agent oplog ${agent}: ${String(err || e).replace(/\s+/g, " ").slice(-400)}`)))
    const started = new Set(), pending = new Map()
    for (const line of out.split("\n")) {
      if (!line.includes('"PendingAgentInvocation"') && !line.includes('"AgentInvocationStarted"')) continue
      const o = JSON.parse(line).entry
      const body = o.invocation?.functionInput?.value?.value?.fields?.[1]?.value
      if (typeof body !== "string" || !body.startsWith('{"wire"')) continue
      const w = JSON.parse(JSON.parse(body).wire)
      if (w.t !== "element" && w.t !== "~inwait") continue
      if (o.type === "AgentInvocationStarted") started.add(o.invocation.idempotencyKey)
      pending.set(o.invocation.idempotencyKey, w)
    }
    let elements = 0, answered = 0, asked = false
    for (const [key, w] of pending) {
      if (w.t === "element") elements++
      else if (started.has(key)) answered = Math.max(answered, w.n)
      else asked = true
    }
    resume(Effect.succeed({ held: elements - answered, asked, elements }))
  })
})
/** An actor agent's call state, read from its oplog (IB-G1, ticket 279): from its last snapshot (one is taken each
 *  invocation), the calls it still serves (`incoming`, its host's), the readers it watches (`readers`) and whether its
 *  watch's timer is armed (`watch`, a `~watch` among its timers); and the `end` wires it was delivered for `handle`,
 *  each its start time (`ends`: what its caller's router sends when it stops the call, `src/shem-golem.ts`'s
 *  `interrupt`; the actor's own watch, ending a call whose reader it finds gone, delivers itself none). */
const callState = (agent, handle) => Effect.callback((resume) => {
  execFile("golem", ["agent", "oplog", "-L", "--format", "json", agent], { encoding: "utf8", maxBuffer: 1 << 30 }, (e, out, err) => {
    if (e || /Failed to read oplog entry/.test(err ?? "")) return resume(Effect.die(new Error(`golem agent oplog ${agent}: ${String(err || e).replace(/\s+/g, " ").slice(-400)}`)))
    let state, ends = []
    for (const line of out.split("\n")) {
      if (line.includes('"type":"Snapshot"')) state = JSON.parse(line).entry.data?.data?.state ?? state
      if (handle === undefined || !line.includes('"AgentInvocationStarted"')) continue
      const o = JSON.parse(line).entry
      const body = o.invocation?.functionInput?.value?.value?.fields?.[1]?.value
      if (typeof body !== "string" || !body.startsWith('{"wire"')) continue
      const w = JSON.parse(JSON.parse(body).wire)
      if (w.t === "end" && w.handle === handle) ends.push(Date.parse(o.timestamp))
    }
    if (state === undefined) return resume(Effect.die(new Error(`${agent}: no snapshot in its oplog`)))
    const host = typeof state.host === "string" ? JSON.parse(state.host) : state.host
    resume(Effect.succeed({
      incoming: Object.keys(host?.incoming ?? {}), readers: Object.keys(state.readers ?? {}),
      watch: (state.timers ?? []).some((t) => JSON.parse(t.wire).t === "~watch"), ends
    }))
  })
})
const invoke = (agent, ...args) => Effect.callback((resume) => {
  execFile("golem", ["agent", "invoke", "-L", "--format", "json", agent, ...args], { encoding: "utf8", maxBuffer: 1 << 24 }, (e, out, err) => {
    const line = out?.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
    resume(e || line === undefined ? Effect.die(new Error(`${agent} ${args.join(" ")}: ${String(err || e || out).replace(/\s+/g, " ").slice(-400)}`)) : Effect.succeed(JSON.parse(JSON.parse(line).resultJson.value.value)))
  })
})
const total = (name) => Actor.client(HbTally)({ name }).total()
/** The element lines a router has read from a request's body, as it records them in the log `name` (IB-G4): each an
 *  entry, those dropped past the log's keep counted. None yet: 0. */
const routerRead = (name) => Effect.map(invoke(`ShemLog(${JSON.stringify(name)})`, "recentJson"), (x) => {
  const o = typeof x === "string" ? JSON.parse(x) : x
  return (o.entries ?? []).length + (o.dropped ?? 0)
})
/** How many waits at the bound a sender has recorded in its wait log `name` (traced: its first element says
 *  `x-shem-test-wait-log: <name>;`, src/shem-golem.ts's `recordWait`). A sender held at the bound says so; one only
 *  slow to send never does, and a count alone reads it as held (ib-mut3, 2026-12-27: `router-fn-unbounded` passed
 *  IB-G4 so). None yet: 0. */
const waits = (name) => routerRead(name)
/** The wires `ibecho` (keyed `k`) keeps waiting, unapplied. */
const parked = (k) => Effect.map(invoke(`ShemIbecho(${JSON.stringify(`arg:${JSON.stringify({ run: k })}`)})`, "waiting"), (w) => w.parked)
/** The pool inboxes made so far, by Golem's `workers/find` listing of the main component (paged; tests only, as
 *  scripts/inbox-pool.mjs, never `golem agent list`): their ids, `ShemInbox("pool-3-<j>")`. Reading one not made would
 *  make it. */
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const component = await new Promise((resolve, reject) => execFile("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8" },
  (e, out, err) => e ? reject(new Error(`golem component get: ${String(err || e).slice(-300)}`)) : resolve(JSON.parse(out.slice(out.indexOf("{"))).componentId)))
const poolInboxes = Effect.promise(async () => {
  const out = []
  for (let cursor, n = 0; n < 1000; n++) {
    const r = await fetch(`${api}/v1/components/${component}/workers/find`, { method: "POST", headers: { ...auth, "content-type": "application/json" }, body: JSON.stringify({ count: 100, precise: true, ...(cursor ? { cursor } : {}) }), signal: AbortSignal.timeout(60_000) })
    const text = await r.text()
    if (r.status !== 200) throw new Error(`the listing's page ${n}: ${r.status} ${text.slice(0, 300)}`)
    const page = JSON.parse(text)
    for (const w of page.workers ?? []) if (/^ShemInbox\("pool-3-\d+"\)$/.test(w.agentId?.agentId ?? "")) out.push(w.agentId.agentId)
    cursor = page.cursor
    if (cursor === undefined || cursor === null || (page.workers ?? []).length === 0) return out
  }
  throw new Error("the listing did not end within 1000 pages")
})
/** The input slots of function calls held now, read from each pool inbox's `slots`: each its elements sent and taken. */
const inputs = Effect.map(Effect.flatMap(poolInboxes, (agents) => Effect.forEach(agents, (agent) => Effect.map(invoke(agent, "slots"), (x) =>
  Object.values(x.slots ?? {}).filter((s) => s.input !== undefined && String(s.handle ?? "").startsWith("in:")).map((s) => ({ handle: s.handle, ...s.input }))), { concurrency: 16 })), (all) => all.flat())
/** The one input slot held now (the check's call's: no other call that receives runs meanwhile); none yet: undefined.
 *  Two fail the read. */
const slot = Effect.flatMap(inputs, (all) => all.length > 1 ? Effect.die(new Error(`HARNESS: ${all.length} input slots held, not one: ${JSON.stringify(all).slice(0, 300)}`)) : Effect.succeed(all[0]))
/** A read past the bound, or none: one failure, whichever of its states is past (`[what, value, most]` each), named in
 *  one wording, "past the bound", with every state's value and most. Which state crosses first is a race of the
 *  sender's and the callee's agents (ib-mut3 read IB-G2's `port-not-applies` with the pulls past and the parked within;
 *  ib-mut4, both past), so a check that named only the first it found said one thing or the other by timing, and a
 *  mutant's judge would have had to accept either. */
const pastBound = (states) => states.some(([, v, most]) => v > most)
  ? `past the bound: ${states.map(([what, v, most]) => `${what} ${v} (at most ${most})`).join(", ")}` : undefined
/** Reads `read` a second apart until `done` holds of it, or `STATE_BY` has passed; `past` names a state beyond the bound,
 *  which fails at once. Answers the last read. */
const until = (what, read, done, past) => Effect.gen(function* () {
  for (const by = Date.now() + STATE_BY; ;) {
    const v = yield* read
    yield* step(`${what}: ${JSON.stringify(v)}`)
    yield* progress(what, v)
    const over = past(v)
    if (over !== undefined) return yield* Effect.die(new Error(over))
    if (done(v)) return v
    if (Date.now() > by) return yield* Effect.die(new Error(`${what}: not reached in ${STATE_BY} ms (the last read ${JSON.stringify(v)})`))
    yield* Effect.sleep("1 second")
  }
})
const element = (i) => `${i}:`.padEnd(SIZE, "x")
/** A client's request whose NDJSON body (its argument, then `N` elements) is read as the router takes it: `pulled`, the
 *  lines the body has given. Its response is not read until `read` (its lines, parsed). */
const streamed = (path, argument, n = N, first = element(0), headers = {}) => {
  let pulled = 0
  const enc = new TextEncoder()
  const body = new ReadableStream({
    pull: (c) => {
      if (pulled === 0) c.enqueue(enc.encode(JSON.stringify({ argument }) + "\n"))
      else if (pulled <= n) c.enqueue(enc.encode(JSON.stringify({ element: pulled === 1 ? first : element(pulled - 1) }) + "\n"))
      else c.close()
      pulled++
    }
  }, { highWaterMark: 0 })
  const abort = new AbortController()
  const response = fetch(`${base}${path}`, { method: "POST", body, duplex: "half", headers: { "content-type": "application/x-ndjson", ...headers }, signal: abort.signal })
  response.catch(() => {})
  // (`reading`: its response read as it comes, its lines counted)
  let text = "", ended = false
  const reading = Effect.sync(() => {
    response.then(async (r) => { const d = new TextDecoder(); for await (const chunk of r.body) text += d.decode(chunk, { stream: true }); ended = true }).catch(() => {})
  })
  const got = () => text.split("\n").slice(0, -1)
  return {
    reading,
    lines: Effect.sync(() => got().length),
    got: Effect.sync(() => ({ lines: got().map((l) => JSON.parse(l)), ended })),
    // (the elements given: the first pull is the argument's line)
    pulled: Effect.sync(() => Math.max(0, Math.min(n, pulled - 1))),
    read: Effect.promise(async () => (await (await response).text()).split("\n").filter((l) => l !== "").map((l) => JSON.parse(l))),
    abort: Effect.sync(() => abort.abort())
  }
}

await check("IB-G1 over HTTP, the router sends an actor no more than it has room for", Effect.gen(function* () {
  const k = run + 1, name = `ib-g1-${run}`, gate = `ib-g1-gate-${run}`, waitLog = `ib-g1-wait-${run}`
  const agent = `ShemIbecho(${JSON.stringify(`arg:${JSON.stringify({ run: k })}`)})`
  const c = streamed(`/ibecho/${encodeURIComponent(`arg:${JSON.stringify({ run: k })}`)}/pour`, { name, times: 1 }, G1_N, `0:x-shem-test-gate: ${gate}; x-shem-test-wait-log: ${waitLog};`.padEnd(SIZE, "x"))
  yield* c.reading
  // (parked: the router says it waits at the bound (its wait log), holding the bound; a count alone also reads a router
  // only slow to send as held, ib-mut3)
  let h = { held: 0, asked: false, elements: 0 }, w = 0
  for (const by = Date.now() + PARK_BY; !(w > 0 && h.held >= HELD);) {
    yield* assert(Date.now() <= by, `the router never parked at the bound in ${PARK_BY} ms (held ${h.held}, asked ${h.asked}, ${w} waits, ${h.elements} sent)`)
    yield* Effect.sleep("1 second")
    h = yield* Effect.catchCause(held(agent), () => Effect.succeed(h))
    w = yield* Effect.catchCause(waits(waitLog), () => Effect.succeed(w))
    yield* step(`pulled ${yield* c.pulled}, sent ${h.elements}, held ${h.held}, asked ${h.asked}, waits ${w}`)
    yield* progress("IB-G1 held, waits", { held: h.held, waits: w })
    yield* assert(h.held <= HELD, `the router held ${h.held} of the actor's input unapplied, past ${HELD} (${h.elements} sent)`)
    // (a call that ended before the router parked fails at once, saying how it ended: ib-g1c's actor failed for good,
    // its call ended interrupted 6 s later, and the check read the actor's oplog until its deadline)
    const g = yield* c.got
    yield* assert(!g.ended, `the call ended before the router parked (held ${h.held}, ${h.elements} sent): ${JSON.stringify(g.lines.at(-1) ?? "no line").slice(0, 300)}`)
  }
  yield* assert(h.held === HELD, `the router parked holding ${h.held}, not ${HELD}`)
  // (the gate opened: the log's entry recorded, through its envelope (`record` is a Shem-to-Shem method, decision 566:
  // with plain arguments its time was read as the protocol, the call refused, and the gate never opened, ib-all2,
  // 2026-12-27); a refusal fails the step)
  yield* Effect.callback((resume) => {
    execFile("golem", ["agent", "invoke", "-L", `ShemLog(${JSON.stringify(gate)})`, "record", ...envelope({ at: Date.now(), agent: "input-bound.mjs", text: "open" })], { encoding: "utf8" },
      (e, out, err) => {
        let refused
        try { if (!e) textAnswerOf(out) } catch (x) { refused = x }
        resume(e || refused ? Effect.die(new Error(`the gate ${gate} not opened: ${String(refused ?? err ?? e).replace(/\s+/g, " ").slice(-400)}`)) : Effect.void)
      })
  })
  yield* step("gate opened")
  const echoesOf = (lines) => lines.filter((l) => Object.hasOwn(l, "element")).map((l) => Number(String(l.element).split(":")[0]))
  for (const until = Date.now() + ECHOED_BY; Date.now() < until && !(yield* c.got).ended && echoesOf((yield* c.got).lines).length < G1_N;) {
    yield* progress("IB-G1 echoed", (yield* c.got).lines.length)
    yield* Effect.sleep("1 second")
  }
  const { lines, ended } = yield* c.got
  const echoes = echoesOf(lines)
  yield* progress("IB-G1 echoed", lines.length)
  yield* assert(JSON.stringify(echoes) === JSON.stringify(Array.from({ length: G1_N }, (_, i) => i)), `the echoes, not 0 to ${G1_N - 1} in order within ${ECHOED_BY} ms: ${JSON.stringify(echoes).slice(0, 200)} (the last line: ${JSON.stringify(lines.at(-1) ?? "none").slice(0, 200)})`)
  // (ticket 279: `pour` never answers (the callee decides, and it decides nothing), so its response stays open while its
  // client reads; one that ended, with an end line or none, ended without its client: Golem's 300 s cut of the HTTP
  // exchange (`exchange_timeout`), which IB-G1 waited for, and took for the end, before)
  yield* assert(!ended, `the response ended before its client left (${lines.length} lines, the last ${JSON.stringify(lines.at(-1) ?? "none").slice(0, 200)})`)
  // (the client, having read all it wanted, leaves: the call ends at the actor, which then serves, watches and times
  // nothing of it (exact state, its last snapshot), within CALL_OVER_BY. Golem stops a router whose caller is gone with no
  // finalizer (README, "A router Golem stops with no finalizer"; deploy-check's deploy-disconnect-prompt), so the end is
  // the actor's watch finding its router ended, or the router's own `end` wire where it ran on to send one (`ends`,
  // said); the `watch-blind` mutant, the watch reading no reader, leaves the call served and its watch armed for good,
  // ticket 279's chain)
  const before = yield* callState(agent)
  yield* assert(before.incoming.length === 1, `the actor serves ${JSON.stringify(before.incoming)}, not one call, before its client leaves`)
  const call = before.incoming[0], left = Date.now()
  yield* c.abort
  yield* step("client left")
  let s = before
  // (`readAt`: when the state read began; a read begun past the bound that finds the call not over fails, so a read
  // under way across the bound, or the second between reads, never does)
  for (const by = left + CALL_OVER_BY; ;) {
    yield* Effect.sleep("1 second")
    const readAt = Date.now()
    s = yield* callState(agent, call)
    yield* progress("IB-G1 after the client left", s)
    if (s.incoming.length === 0 && s.readers.length === 0 && !s.watch) break
    yield* assert(readAt <= by, `the call ${call} not over at the actor ${CALL_OVER_BY} ms after its client left (a read begun ${readAt - left} ms after): ${JSON.stringify(s)}`)
  }
  return `the router parked holding ${h.held} (${h.elements} sent) while the actor's turn waited, then all ${G1_N} came back in order; its client left, and the call was over at the actor ${Date.now() - left} ms later at most (${s.ends.length === 0 ? "its watch ended it, no end wire from its router" : `its router's end wire ${s.ends[0] - left} ms after`}), serving, watching and timing nothing of it`
}), `${PARK_BY + ECHOED_BY + CALL_OVER_BY + 60_000} millis`)

await check("IB-G2 a sender in a function's worker sends an actor no more than it has room for", Effect.gen(function* () {
  const k = run + 2, name = `ib-g2-${run}`
  const f = yield* Effect.forkChild(Fn.client(IbFeed)({ run: k, name, n: N, size: SIZE, to: "actor" }))
  const pulls = total(`${name}-pulled`)
  // (at the bound: the sender says it waits there (its wait log), with the bound and its ask parked)
  const s = yield* until("parked, pulled, waits", Effect.all({ parked: parked(k), pulled: pulls, waits: waits(`${name}-wait`) }), (v) => v.waits > 0 && v.parked === HELD + 1,
    (v) => pastBound([[`the actor parked, of ${HELD} elements and an ask,`, v.parked, HELD + 1], [`the sender pulled, of ${N},`, v.pulled, 2 * HELD + 2]]))
  // (at the bound, its ask unanswered: what it has pulled now is all it may)
  const pulled = yield* pulls, applied = yield* total(name)
  yield* Fiber.interrupt(f)
  yield* assert(pulled <= 2 * HELD + 2, `the sender pulled ${pulled} of ${N} (${applied} applied) with ${s.parked} parked, past ${2 * HELD + 2}`)
  return `the actor parked ${s.parked} (${applied} applied), the sender then pulled ${pulled} of ${N}`
}), `${STATE_BY + 60_000} millis`)

await check("IB-G3 a sender in a function's worker sends a function call no more than its run has taken and room for", Effect.gen(function* () {
  const k = run + 3, name = `ib-g3-${run}`
  const f = yield* Effect.forkChild(Fn.client(IbFeed)({ run: k, name, n: N, size: SIZE, to: "function" }))
  const pulls = total(`${name}-pulled`)
  // (at the bound: the sender says it waits there (its wait log), the slot holding the bound)
  const s = yield* until("input slot, pulled, waits", Effect.all({ slot, pulled: pulls, waits: waits(`${name}-wait`) }), (v) => v.waits > 0 && v.slot !== undefined && v.slot.taken >= 1 && v.slot.sent - v.slot.taken === HELD,
    (v) => pastBound([[`the input slot held untaken, of ${v.slot?.sent ?? 0} sent,`, v.slot === undefined ? 0 : v.slot.sent - v.slot.taken, HELD], [`the sender pulled, of ${N}, while the run took ${v.slot?.taken ?? 0},`, v.pulled, HELD + 2]]))
  // (at the bound: what it has pulled now is all it may, and the slot is sent nothing more)
  const pulled = yield* pulls, again = yield* slot
  yield* assert(pulled <= HELD + 2, `the sender pulled ${pulled} of ${N} with the input slot at the bound, past ${HELD + 2}`)
  yield* assert(again?.sent === s.slot.sent, `the input slot was sent more at the bound: ${JSON.stringify(s.slot)}, then ${JSON.stringify(again)}`)
  yield* Actor.client(Gate)({ run: k }).open()
  const ended = yield* Fiber.join(f)
  yield* assert(ended === `done ${N}`, `ibfeed: ${ended}`)
  const took = yield* total(name)
  yield* assert(took === N, `the run took ${took}, not ${N}`)
  return `the input slot held ${s.slot.sent - s.slot.taken} untaken (${s.slot.sent} sent), the sender pulled ${pulled} while the run waited, then all ${N}`
}), `${STATE_BY + 240_000} millis`)

await check("IB-G4 over HTTP, the router sends a function call no more than its run has taken and room for", Effect.gen(function* () {
  const k = run + 4, name = `ib-g4-${run}`, readLog = `ib-g4-read-${run}`, waitLog = `ib-g4-wait-${run}`
  const c = streamed("/fn/ibslow", { run: k, name, n: N }, N, `0:x-shem-test-wait-log: ${waitLog};`.padEnd(SIZE, "x"), { "x-shem-test-read-log": readLog })
  const read = routerRead(readLog)
  // (at the bound: the router says it waits there (its wait log), the slot holding the bound; ib-mut3's
  // `router-fn-unbounded`, only slow to send, was read at 7 untaken as if held)
  const s = yield* until("input slot, read, waits", Effect.all({ slot, read, waits: waits(waitLog) }), (v) => v.waits > 0 && v.slot !== undefined && v.slot.taken >= 1 && v.slot.sent - v.slot.taken === HELD,
    (v) => pastBound([[`the input slot held untaken, of ${v.slot?.sent ?? 0} sent,`, v.slot === undefined ? 0 : v.slot.sent - v.slot.taken, HELD], [`the router read from the body, of ${N}, while the run took ${v.slot?.taken ?? 0},`, v.read, HELD + 2]]))
  // (at the bound: what the router has read now is all it may, and the slot is sent nothing more)
  const taken = yield* read, again = yield* slot
  yield* assert(taken <= HELD + 2, `the router read ${taken} of ${N} from the body with the input slot at the bound, past ${HELD + 2}`)
  yield* assert(again?.sent === s.slot.sent, `the input slot was sent more at the bound: ${JSON.stringify(s.slot)}, then ${JSON.stringify(again)}`)
  yield* Actor.client(Gate)({ run: k }).open()
  const lines = yield* c.read
  yield* assert(JSON.stringify(lines.at(-1)) === JSON.stringify({ result: N }), `the end: ${JSON.stringify(lines.at(-1))?.slice(0, 200)}`)
  const took = yield* total(name)
  yield* assert(took === N, `the run took ${took}, not ${N}`)
  return `the input slot held ${s.slot.sent - s.slot.taken} untaken (${s.slot.sent} sent), the router read ${taken} while the run waited, then all ${N}`
}), `${STATE_BY + 240_000} millis`)
process.exit(failed ? 1 : 0)
