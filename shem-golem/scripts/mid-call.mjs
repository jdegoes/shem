// The mid-call bound on Golem (ticket 81, decision 719, amending decision 485): a started function call whose worker
// gives no sign of life for `MID_CALL_BOUND` (FIRST_START + IN_RUN_CAP, 68 s) is over for its caller, who hears
// `Unavailable` (`Unconfirmed`, ran: true) if it has had no element; a live call longer than that is never cut.
// - MC-1: a router's call of `fnfreeze` (src/app.ts), whose run keeps its worker busy in its own code for FREEZE ms,
//   nothing of it running meanwhile (its run's watch and poller included), as a run frozen in a host call that never
//   returns is: the router answers 500 `Unconfirmed`, ran: true, naming the mid-call bound, before the freeze ends;
//   and the call's inbox (`held`, the router's trace naming it) took the writer for lost (`writerLostAt`) no sooner than
//   the bound after its last sign of life (`writerSeen`), and at most SLACK later (a handshake: both times are the
//   inbox's own).
// - MC-2: the control, at the same time: a router's call of `fnsleep` that sleeps BOUND + 12 s, its worker live (its
//   watch looks at the lease every `IN_RUN_CAP` at most), answers 200 with its result: never cut.
// - MC-3: a router's slow poll reaches its log, and the call answers: MC-11's control, its client staying (below).
// - MC-4 (ticket 144, decision 776): a caller in a function's worker (`fnvia`, src/app.ts) calls `fnfreeze`, whose run
//   is busy in its own code from its first instant, before its watch's first lease read (about 3.5 s in): the call is
//   taken for lost at the bound all the same, armed at its begin (its worker's lease read before the run), and the
//   caller hears `Unavailable` `Unconfirmed` whose detail says how long the worker was silent, 68 s to 70 s (SLACK: a
//   caller in a worker that is not streamed to touches its inbox every second). Live mutant `worker-call-unarmed` (no
//   read before the run): the call is never armed, and answers once the freeze is over, "not taken as lost".
// - MC-5: the control, at the same time: `fnvia` calls `fnsleep` for SLEEP ms, its worker live: "ok".
// - MC-6 (ticket 144, decision 776): a router's actor call, `longturn.spinTo`, whose one turn blocks its actor's event
//   loop for FREEZE ms (pure arithmetic ended by the clock at an absolute deadline, so every evaluation of the turn ends
//   then: ticket 405, as attach-long-turn.mjs does; the mutant `calibrated`, SHEM_CLOCK_MUTANT, sizes it as before from a
//   calibrating spin, and with the server stopped while it calibrates, SHEM_PLANT_STALL=mc:<ms>, its turn comes out
//   short of the bound and the check fails): armed at the invocation's begin, the actor's agent's lease
//   read before its turn, it answers 500 `Unavailable` `Unconfirmed` for the actor, ran: true, its detail saying the
//   actor's agent gave no sign of life for 68 s to 70 s, before the turn ends. Live mutant `actor-call-unarmed` (an
//   actor's lease read no sign of life): answered only after the turn, "the frozen actor call was not taken as lost".
// - MC-7: the control, at the same time: a router's call of `sleeper.nap`, whose actor waits SLEEP ms for its call of
//   `fnsleep`, live (its watch reads the call's lease at least every `IN_RUN_CAP`): 200 with its result. Live mutant
//   `actor-watch-not-life` (the watch's reads no sign of life, the begin's still one): cut at the bound.
// - MC-8 (ticket 144, decision 776): a submission of `longturn.spinTo` whose turn blocks its actor's event loop for
//   SUBMIT_FREEZE ms, attached once the bound has passed (BOUND + 3 s in): the attach's first look, through the frozen
//   actor's agent, waits its `ATTACH_BOUND` (50 s), and the router then peeks the record, which answers the loss: 500
//   `Unavailable` `Unconfirmed` for the actor, ran: true, within ATTACH_BOUND + SLACK, before the turn ends. Once the
//   turn is over, an attach hears its real end, 200 with the time it stopped, past its deadline: the loss was never stored as the record's end.
//   Live mutants `record-unbounded` (no look judges the writer: "running" at the bound, "not taken as lost") and
//   `record-loss-stored` (the loss stored: "the real end was not kept").
// - MC-9: the control, at the same time: a submission of `sleeper.nap` that waits SLEEP ms for its call, attached by
//   nobody until BOUND + 4 s in, and then attached: 200 with its result, never the loss (the actor's watch touches a
//   running record each look). Live mutant `record-untouched` (the watch touches none): "answered 500".
// - MC-10 (decision 776, found by DR-5 on 1fa32a8f): a router's call of `idcaller.pair`, whose one turn sends two wires,
//   each to an actor not there whose send is held TURN_HOLD ms (traced, `x-shem-test-send-hold-<ms>`), live, longer
//   together than the bound: never cut, 200 with both sends' outcomes, after both holds. At the edge: each hold is
//   `FIRST_START` (60 s), the longest one awaited host call of a turn may lawfully take, so each silence between the
//   turn's signs of life (one before each host call, src/turn-beat.ts) is the longest a live turn has, within `BEAT`.
//   Live mutant `turn-beat-dropped` (a turn's sign of life only at its start, as 144 (b) had it): "answered 500".
// - MC-11 (ticket 163): a router's slow poll reaches its log when its client leaves before the call ends (below; live
//   mutant `poll-slow-kept-for-later`).
// - MC-12 (ticket 146, decision 776's semantics for an actor's call, decision 391's parity): a router's call of
//   `actvia.via` (src/app.ts), whose turn calls `fnfreeze`, its worker busy from its first instant for FREEZE ms: the
//   worker's claim slot, from its begin, hears no beat (`wBeat`), and its watch, looking every `WATCH_PACE`, ends the
//   call by name at the bound, so the actor hears `Unavailable` `Unconfirmed` whose detail says how long the worker was
//   silent, BOUND to BOUND + WATCH_PACE + SLACK, before the freeze ends. Then, the freeze over and its late end stale (at
//   a risen generation), a short call of the same actor answers: the late end did it no harm. Live mutant
//   `actor-fn-unwatched` (the watch judges no actor's call's silence): answered only once the freeze is over, "the
//   frozen call was not taken as lost".
// - MC-13: the control, at the same time: `actvia.via` calls `fnsleep` for SLEEP ms, its worker live (a beat every
//   `WORKER_BEAT`): "ok", never cut. Live mutant `worker-beat-dropped` (the run gives its slot no beat): cut at the bound.
// Live mutant `mid-call-unbounded` (scripts/receipt-retention-mutants.mjs: `writerLost` never fires): MC-1 answers
// only once the freeze ends, 200, "the frozen call was not taken as lost". The offline rule's own cases and mutants
// are scripts/mid-call-check.mjs's (setup part).
//   node scripts/mid-call.mjs <run>
import { need, serverGroup } from "./env.mjs"
import { calibrated, calibration, deadlineIn, stall } from "shem/test-clock"
import { bound } from "./src-bounds.mjs"
import { sayWhileQuiet } from "./said-progress.mjs"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"

const run = process.argv[2] ?? String(Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const BOUND = 60_000 + 8_000
const FREEZE = BOUND + 40_000
const SLEEP = BOUND + 12_000
/** How much later than the bound the inbox may take its writer for lost: the router polls the inbox at most every
 *  `POLL_MAX` (250 ms) while its call runs, and each poll is judged as of its own time; a poll's round trip on a server
 *  running nothing else is well under a second (leases.mjs's SLACK, 2.5 s, for the same kind of judgment). */
const SLACK = 2_500
/** Each request waits as long as Shem may take to answer it on its path, read from src/shem-golem.ts (decision 705),
 *  so the check sees Shem's own answer, never a timeout of its own before it (ticket 164: MC-7's run, queued behind a
 *  worker left in its invocation, was answered at `WORKER_BEGIN`, 180 s, after the 168 s this check used to wait, and
 *  the check heard nothing). A router's function call not begun within `REQUEST_BUDGET` is fenced and answered; a run
 *  sent from a worker or an actor waits up to `FIRST_START` for a worker, then up to `WORKER_BEGIN` to begin, cut by
 *  its claim agent's watch, which looks every `WATCH_PACE`; an actor's agent is found or made within `FIRST_START`.
 *  Then the run takes its own time. SLACK on top, for the answer's way back. */
const ROUTER_BEGIN = bound("REQUEST_BUDGET")
const POOLED_BEGIN = bound("FIRST_START") + bound("WORKER_BEGIN") + bound("WATCH_PACE")
const ACTOR_START = bound("FIRST_START")
/** How often a worker's claim agent looks at its held slots (MC-12: the end by name comes at its first look past the
 *  bound). */
const PACE = bound("WATCH_PACE")
const within = (...ms) => ms.reduce((a, b) => a + b, 0) + SLACK
sayWhileQuiet("mid-call")
let failed = false
const say = (name, wrong) => { if (wrong.length === 0) console.log(`ok - ${name}`); else { failed = true; console.log(`not ok - ${name}: ${wrong.join("; ")}`) } }
/** Two call handles in one pool inbox and one worker claim agent (ticket 139: run r2 put its calls together by
 *  chance): both are chosen by the handle's SHA-256 (`poolInboxOf`, `claimWorker`; 16 inboxes, 8 claim agents), so two
 *  handles whose first 8 hex digits agree mod 16 share both. The router takes each from `x-shem-test-handle`. */
const bucket = (key) => parseInt(createHash("sha256").update(`http-${key}`).digest("hex").slice(0, 8), 16) % 16
const together = (() => {
  const first = `mc-${run}-0`, want = bucket(first)
  for (let i = 1; ; i++) if (bucket(`mc-${run}-${i}`) === want) return [first, `mc-${run}-${i}`]
})()
/** A request's answer, or, if it has none (its timeout passed, or the connection failed), status 0 and why: judged as
 *  every other answer, never thrown (fl8: one call unanswered past its timeout threw, and no check had a verdict). */
const answerOf = (url, init) => fetch(url, init).then(async (r) => ({ status: r.status, text: await r.text(), headers: Object.fromEntries(r.headers) }),
  (e) => ({ status: 0, text: `no answer: ${e?.name ?? ""} ${e?.message ?? e}`, headers: {} }))
/** A router's call of `fn`, answered within `wait` (`within`: its path's bounds and its run's own time). */
const post = async (fn, body, key, wait) => {
  const t = Date.now()
  const r = await answerOf(`${base}/fn/${fn}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json", "x-shem-test-handle": key }, signal: AbortSignal.timeout(wait) })
  return { ...r, ms: Date.now() - t }
}
const json = (t) => { try { return JSON.parse(t) } catch { return undefined } }
/** A body as text: JSON for anything not a string, so a log never reads `[object Object]` (an error's reason, its 503's). */
const shown = (v) => typeof v === "string" ? v : JSON.stringify(v)
/** The router's call and its pool inbox, from the slot its first poll names in the trace it sends with its answer. */
const traced = (headers) => {
  for (const [s] of JSON.parse(headers["x-shem-trace"] ?? "[]")) {
    const of = /^poll: of (pool-3-\d+)~[^~]+~\d+~\d+~(.+)$/.exec(s)
    if (of) return { call: of[2], inbox: of[1] }
  }
  return undefined
}
const held = (inbox, call) => new Promise((resolve) => execFile("golem", ["agent", "invoke", "-L", "--format", "json", `ShemInbox(${JSON.stringify(inbox)})`, "held", JSON.stringify(call)], { encoding: "utf8", timeout: 60_000 }, (e, out) => {
  const line = e ? undefined : out.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  resolve(line === undefined ? { error: String(e?.message ?? out).slice(-300) } : JSON.parse(JSON.parse(line).resultJson.value.value))
}))

console.log(`# mid-call: both calls in pool inbox pool-3-${bucket(together[0])} and claim agent wpool-3-${bucket(together[0]) % 8} (handles http-${together.join(", http-")})`)
// (MC-1's inbox read as soon as its call answers, before its slot is let go: not once every call here is in, which
// may be after the freeze is over and the call's slot gone, as in ticket 144's mutant run)
const inboxAtAnswer = async (r) => { const at = traced(r.headers); return { ...r, at, inbox: at === undefined ? undefined : await held(at.inbox, at.call) } }
/** A turn that does nothing long (`next`): its own time, at most. */
const PROMPT_TURN = 30_000
/** A router's call of an actor's method, answered within `wait` (by default its agent's start and a short turn). */
const actorPost = async (actor, key, method, body, wait = within(ACTOR_START, PROMPT_TURN)) => {
  const t = Date.now()
  const r = await answerOf(`${base}/${actor}/${encodeURIComponent(`arg:${JSON.stringify(key)}`)}/${method}`, { method: "POST", ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { "content-type": "application/json" } }), signal: AbortSignal.timeout(wait) })
  return { status: r.status, text: r.text, ms: Date.now() - t }
}
// (its longturn actors keyed by this check's name, the run and the time, each by its own use: never one key plus one)
const stamp = String(Date.now()).slice(-9)
const spinKey = { run: `mc-${run}-${stamp}-spin` }
// (the agent made first, by a `next`, as attach-long-turn.mjs does: a calibration that also made the agent took its
// making, 9 s and more under load, for spinning, and sized the turn eleven times too short, ticket 144's run mc-g1)
const made = await actorPost("longturn", spinKey, "next")
if (made.status !== 200) { console.log(`not ok - MC-6 making its actor: answered ${made.status}: ${made.text.slice(0, 300)}`); process.exit(1) }
// (the frozen turns, MC-6's and MC-8's: `spinTo`, each ended by the clock at its deadline, FREEZE or SUBMIT_FREEZE from
// its call. Under the mutant `calibrated`, as before: rounds of `spin` sized from a calibrating spin of 16 rounds timed
// from outside, the planted slow machine stopping the server there)
const cal = calibrated() ? calibration(16, 1) : undefined
if (cal) {
  cal.begin(); stall("mc", serverGroup())
  const c = await actorPost("longturn", spinKey, "spin", { rounds: cal.rounds })
  cal.end()
  if (c.status !== 200) { console.log(`not ok - MC-6 calibration: answered ${c.status}: ${c.text.slice(0, 300)}`); process.exit(1) }
  console.log(`# mid-call: calibrated: a spin's round ${cal.perRound().toFixed(1)} ms as a caller sees it; MC-6's turn ${cal.for(FREEZE)} rounds`)
} else stall("mc", serverGroup())
/** A frozen turn of `ms` from now: the method and its argument. */
const frozenTurn = (ms) => cal ? { method: "spin", body: { rounds: cal.for(ms) } } : { method: "spinTo", body: { until: deadlineIn(ms) } }
// (MC-8, MC-9: a submission, and its attaches; each answer with its time from the submission)
const SUBMIT_FREEZE = BOUND + 50_000 + 40_000, ATTACH_BOUND = 50_000
const after = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const receiptOf = async (actor, key, method, body) => {
  const r = await answerOf(`${base}/${actor}/${encodeURIComponent(`arg:${JSON.stringify(key)}`)}/${method}/receipts`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(within(ACTOR_START)) })
  const text = r.text
  return r.status === 202 ? json(text)?.handle : `HARNESS: submitted ${r.status}: ${text.slice(0, 200)}`
}
/** An attach to a submission, answered within `wait`, counted from the submission (`t0`): its path's bounds and its
 *  turn's own time, less the time already gone. */
const attachTo = async (actor, key, method, handle, t0, wait) => {
  const t = Date.now()
  const r = await answerOf(`${base}/${actor}/${encodeURIComponent(`arg:${JSON.stringify(key)}`)}/${method}/receipts/${encodeURIComponent(handle)}`, { method: "POST", signal: AbortSignal.timeout(Math.max(SLACK, wait - (t - t0))) })
  return { status: r.status, text: r.text, ms: Date.now() - t, at: t - t0 }
}
const submitKey = { run: `mc-${run}-${stamp}-submit` }
// (MC-10: a turn of two sends, each held TURN_HOLD ms, longer together than the bound: each `FIRST_START`, the edge)
const TURN_HOLD = 60_000
const turnKey = { run: Number(String(Date.now() + 2).slice(-9)) }
const heldSend = (tag) => `create:x-shem-test-send-hold-${TURN_HOLD}-mc10${tag}-${run}`
const frozenSubmission = (async () => {
  const turn = frozenTurn(SUBMIT_FREEZE)
  const t0 = Date.now(), handle = await receiptOf("longturn", submitKey, turn.method, turn.body)
  if (handle.startsWith("HARNESS")) return { error: handle }
  await after(BOUND + 3_000 - (Date.now() - t0))
  const lost = await attachTo("longturn", submitKey, turn.method, handle, t0, within(ACTOR_START, SUBMIT_FREEZE))
  // (the real end, once the turn is over: attached again until it answers other than "running", at most 4 times)
  await after(Math.max(0, SUBMIT_FREEZE + 2_000 - (Date.now() - t0)))
  let real
  for (let i = 0; i < 4; i++) { real = await attachTo("longturn", submitKey, turn.method, handle, t0, within(ACTOR_START, SUBMIT_FREEZE)); if (real.status !== 202) break }
  // (its real end: `spinTo`'s, the time it stopped, at or past its deadline; `spin`'s, its rounds)
  return { lost, real, ended: (v) => cal ? v === turn.body.rounds : typeof v === "number" && v >= turn.body.until }
})()
const liveSubmission = (async () => {
  const t0 = Date.now(), handle = await receiptOf("sleeper", { run: `mc-${run}-sub` }, "nap", { run: `mc-${run}-sub`, millis: SLEEP, step: 0 })
  if (handle.startsWith("HARNESS")) return { error: handle }
  await after(BOUND + 4_000 - (Date.now() - t0))
  return { live: await attachTo("sleeper", { run: `mc-${run}-sub` }, "nap", handle, t0, within(ACTOR_START, POOLED_BEGIN, SLEEP)) }
})()
const viaKey = { run: `mc-${run}-avf` }
const [frozen, slept, viaFrozen, viaSlept, actorFrozen, actorSlept, submittedFrozen, submittedLive, turnSends, actorViaFrozen, actorViaSlept] = await Promise.all([post("fnfreeze", { ms: FREEZE }, together[0], within(ROUTER_BEGIN, FREEZE)).then(inboxAtAnswer), post("fnsleep", { run: `mc-${run}`, millis: SLEEP, step: 0 }, together[1], within(ROUTER_BEGIN, SLEEP)),
  post("fnvia", { fn: "freeze", ms: FREEZE, run: `mc-${run}-via` }, `mc-${run}-via-0`, within(ROUTER_BEGIN, POOLED_BEGIN, FREEZE)), post("fnvia", { fn: "sleep", ms: SLEEP, run: `mc-${run}-via` }, `mc-${run}-via-1`, within(ROUTER_BEGIN, POOLED_BEGIN, SLEEP)),
  (() => { const turn = frozenTurn(FREEZE); return actorPost("longturn", spinKey, turn.method, turn.body, within(ACTOR_START, FREEZE)) })(), actorPost("sleeper", { run: `mc-${run}-nap` }, "nap", { run: `mc-${run}-nap`, millis: SLEEP, step: 0 }, within(ACTOR_START, POOLED_BEGIN, SLEEP)),
  frozenSubmission, liveSubmission, actorPost("idcaller", turnKey, "pair", { key: heldSend("a"), other: heldSend("b") }, within(ACTOR_START, 2 * TURN_HOLD)),
  actorPost("actvia", viaKey, "via", { fn: "freeze", ms: FREEZE, run: `mc-${run}-avf` }, within(ACTOR_START, POOLED_BEGIN, FREEZE)),
  actorPost("actvia", { run: `mc-${run}-avs` }, "via", { fn: "sleep", ms: SLEEP, run: `mc-${run}-avs` }, within(ACTOR_START, POOLED_BEGIN, SLEEP))])
{
  const wrong = [], b = json(frozen.text), u = b?.unavailable
  if (frozen.status === 200) wrong.push(`the frozen call was not taken as lost: answered 200 after ${frozen.ms} ms (${frozen.text.slice(0, 100)})`)
  else {
    if (frozen.status !== 500) wrong.push(`answered ${frozen.status}, not 500`)
    if (u?.reason?._tag !== "Unconfirmed" || u?.ran !== true) wrong.push(`not Unavailable Unconfirmed, ran true: ${frozen.text.slice(0, 300)}`)
    if (!String(u?.reason?.detail).includes("mid-call bound")) wrong.push(`its detail does not name the mid-call bound: ${u?.reason?.detail}`)
  }
  if (frozen.ms >= FREEZE) wrong.push(`answered after ${frozen.ms} ms, once the freeze (${FREEZE} ms) was over`)
  const at = frozen.at
  if (at === undefined) wrong.push("no call in the router's trace")
  else if (wrong.length > 0) wrong.push(`answered after ${frozen.ms} ms; its inbox: ${JSON.stringify(frozen.inbox)}; the trace: ${frozen.headers["x-shem-trace"]?.slice(-1500)}`)
  else {
    const h = frozen.inbox
    const gap = h?.writerLostAt - h?.writerSeen
    if (!(gap >= BOUND && gap <= BOUND + SLACK)) wrong.push(`the inbox took its writer for lost ${gap} ms after its last sign of life, not ${BOUND} to ${BOUND + SLACK} (${JSON.stringify(h)})`)
    else console.log(`# mid-call: lost ${gap} ms after the writer's last sign of life; the router answered after ${frozen.ms} ms`)
  }
  say(`MC-1 a router's call whose worker freezes for ${FREEZE / 1000} s is answered Unavailable Unconfirmed at the mid-call bound (${BOUND / 1000} s)`, wrong)
}
{
  const wrong = []
  if (slept.status !== 200 || json(slept.text) !== SLEEP) {
    const at = traced(slept.headers)
    wrong.push(`answered ${slept.status} after ${slept.ms} ms: ${slept.text.slice(0, 300)}; its inbox: ${at === undefined ? "not traced" : JSON.stringify(await held(at.inbox, at.call))}; the trace: ${slept.headers["x-shem-trace"]?.slice(-1500)}`)
  }
  say(`MC-2 a router's call that sleeps ${SLEEP / 1000} s, its worker live, is never cut`, wrong)
}
{
  const wrong = [], said = shown(json(viaFrozen.text) ?? viaFrozen.text)
  const silent = Number(/no sign of life for (\d+) s/.exec(said)?.[1])
  if (viaFrozen.status !== 200) wrong.push(`HARNESS: fnvia answered ${viaFrozen.status} after ${viaFrozen.ms} ms: ${viaFrozen.text.slice(0, 300)}`)
  else if (said.startsWith("ok")) wrong.push(`the frozen call was not taken as lost: ${said}`)
  // (the caller's text is the cause's first line: Unavailable, and its Unconfirmed reason's detail, which says so)
  else if (!said.startsWith("failed: fnfreeze: Unavailable:") || !said.includes("mid-call bound") || !said.includes("cannot confirm the call's outcome")) wrong.push(`not Unavailable Unconfirmed at the mid-call bound: ${said.slice(0, 300)}`)
  else if (!(silent >= BOUND / 1000 && silent <= (BOUND + SLACK) / 1000)) wrong.push(`taken for lost after ${silent} s of silence, not ${BOUND / 1000} to ${Math.floor((BOUND + SLACK) / 1000)}: ${said.slice(0, 300)}`)
  else console.log(`# mid-call: the worker's call lost after ${silent} s of silence: ${said.slice(-60)}`)
  say(`MC-4 a call from a worker whose callee freezes from its first instant is answered Unavailable Unconfirmed at the mid-call bound (${BOUND / 1000} s)`, wrong)
}
{
  const wrong = [], said = shown(json(viaSlept.text) ?? viaSlept.text)
  if (viaSlept.status !== 200 || !said.startsWith(`ok ${SLEEP} `)) wrong.push(`answered ${viaSlept.status} after ${viaSlept.ms} ms: ${said.slice(0, 300)}`)
  say(`MC-5 a call from a worker whose callee sleeps ${SLEEP / 1000} s, live, is never cut`, wrong)
}
{
  const wrong = [], u = json(actorFrozen.text)?.unavailable
  const silent = Number(/its actor's agent gave no sign of life for (\d+) s/.exec(String(u?.reason?.detail))?.[1])
  if (actorFrozen.status === 200) wrong.push(`the frozen actor call was not taken as lost: answered 200 after ${actorFrozen.ms} ms (${actorFrozen.text.slice(0, 100)})`)
  else if (actorFrozen.status !== 500 || u?.kind !== "actor" || u?.name !== "longturn" || u?.reason?._tag !== "Unconfirmed" || u?.ran !== true || !String(u?.reason?.detail).includes("mid-call bound")) wrong.push(`not 500 Unavailable Unconfirmed for the actor longturn, ran true, at the mid-call bound: ${actorFrozen.status} ${actorFrozen.text.slice(0, 300)}`)
  else if (!(silent >= BOUND / 1000 && silent <= (BOUND + SLACK) / 1000)) wrong.push(`taken for lost after ${silent} s of silence, not ${BOUND / 1000} to ${Math.floor((BOUND + SLACK) / 1000)}: ${u.reason.detail}`)
  else if (actorFrozen.ms >= FREEZE) wrong.push(`answered after ${actorFrozen.ms} ms, once the turn (${FREEZE} ms) was over`)
  else console.log(`# mid-call: the actor's call lost after ${silent} s of silence, answered after ${actorFrozen.ms} ms`)
  say(`MC-6 a router's actor call whose turn blocks its actor's event loop for ${FREEZE / 1000} s is answered Unavailable Unconfirmed at the mid-call bound (${BOUND / 1000} s)`, wrong)
}
{
  const wrong = []
  if (actorSlept.status !== 200 || json(actorSlept.text) !== SLEEP) wrong.push(`answered ${actorSlept.status} after ${actorSlept.ms} ms: ${actorSlept.text.slice(0, 300)}`)
  say(`MC-7 a router's actor call whose actor waits ${SLEEP / 1000} s for its own call, live, is never cut`, wrong)
}
{
  const wrong = [], { lost, real, ended, error } = submittedFrozen, u = json(lost?.text ?? "")?.unavailable
  if (error !== undefined) wrong.push(error)
  else if (lost.status === 202 || lost.status === 200) wrong.push(`the frozen submission was not taken as lost: its attach at ${lost.at} ms answered ${lost.status} after ${lost.ms} ms (${lost.text.slice(0, 100)})`)
  else if (lost.status !== 500 || u?.kind !== "actor" || u?.name !== "longturn" || u?.reason?._tag !== "Unconfirmed" || u?.ran !== true || !String(u?.reason?.detail).includes("mid-call bound")) wrong.push(`not 500 Unavailable Unconfirmed for the actor longturn, ran true, at the mid-call bound: ${lost.status} ${lost.text.slice(0, 300)}`)
  else if (lost.ms > ATTACH_BOUND + SLACK) wrong.push(`its attach at ${lost.at} ms answered after ${lost.ms} ms, past ATTACH_BOUND + SLACK (${ATTACH_BOUND + SLACK} ms)`)
  else if (lost.at + lost.ms >= SUBMIT_FREEZE) wrong.push(`answered ${lost.at + lost.ms} ms in, once the turn (${SUBMIT_FREEZE} ms) was over`)
  else if (real.status !== 200 || !ended(json(real.text))) wrong.push(`the real end was not kept: once the turn was over, an attach at ${real.at} ms answered ${real.status}: ${real.text.slice(0, 300)}`)
  else console.log(`# mid-call: the frozen submission's attach at ${lost.at} ms answered the loss after ${lost.ms} ms (${u.reason.detail.slice(0, 80)}); at ${real.at} ms its real end, ${real.text}`)
  say(`MC-8 a submission whose turn blocks its actor's event loop for ${SUBMIT_FREEZE / 1000} s: an attach past the bound hears Unavailable Unconfirmed, and a later one its real end`, wrong)
}
{
  const wrong = [], { live, error } = submittedLive
  if (error !== undefined) wrong.push(error)
  else if (live.status !== 200 || json(live.text) !== SLEEP) wrong.push(`its attach at ${live.at} ms answered ${live.status} after ${live.ms} ms: ${live.text.slice(0, 300)}`)
  say(`MC-9 a submission whose actor waits ${SLEEP / 1000} s for its own call, live, unattached until past the bound, is never taken as lost`, wrong)
}
{
  const wrong = [], said = json(turnSends.text)
  if (turnSends.status !== 200) wrong.push(`answered ${turnSends.status} after ${turnSends.ms} ms: ${turnSends.text.slice(0, 300)}`)
  else if (!/^(failed|interrupted) (failed|interrupted)$/.test(shown(said))) wrong.push(`not both sends' outcomes: ${turnSends.text.slice(0, 300)}`)
  else if (turnSends.ms < 2 * TURN_HOLD) wrong.push(`HARNESS: answered after ${turnSends.ms} ms, before both holds (${2 * TURN_HOLD} ms) were over: the check proves nothing`)
  else console.log(`# mid-call: the turn of two held sends answered ${shown(said)} after ${turnSends.ms} ms`)
  say(`MC-10 a router's actor call whose one turn sends two wires, each held ${TURN_HOLD / 1000} s, live, is never cut`, wrong)
}
{
  const wrong = [], said = shown(json(actorViaFrozen.text) ?? actorViaFrozen.text)
  const silent = Number(/gave no sign of life for (\d+) s/.exec(said)?.[1])
  if (actorViaFrozen.status !== 200) wrong.push(`HARNESS: actvia answered ${actorViaFrozen.status} after ${actorViaFrozen.ms} ms: ${actorViaFrozen.text.slice(0, 300)}`)
  else if (said.startsWith("ok")) wrong.push(`the frozen call was not taken as lost: ${said} after ${actorViaFrozen.ms} ms`)
  else if (!said.startsWith("failed: fnfreeze: Unavailable:") || !said.includes("mid-call bound") || !said.includes("cannot confirm the call's outcome")) wrong.push(`not Unavailable Unconfirmed at the mid-call bound: ${said.slice(0, 300)}`)
  else if (!(silent >= BOUND / 1000 && silent <= (BOUND + PACE + SLACK) / 1000)) wrong.push(`taken for lost after ${silent} s of silence, not ${BOUND / 1000} to ${Math.floor((BOUND + PACE + SLACK) / 1000)}: ${said.slice(0, 300)}`)
  else if (actorViaFrozen.ms >= FREEZE) wrong.push(`answered after ${actorViaFrozen.ms} ms, once the freeze (${FREEZE} ms) was over`)
  else {
    // (the freeze over by now, every call above having taken FREEZE: the worker's late end, stale, harmed nothing)
    const after = await actorPost("actvia", viaKey, "via", { fn: "sleep", ms: 1_000, run: `mc-${run}-avf` }, within(ACTOR_START, POOLED_BEGIN, 1_000))
    const later = shown(json(after.text) ?? after.text)
    if (after.status !== 200 || !later.startsWith("ok 1000")) wrong.push(`once the freeze was over, the same actor's short call answered ${after.status} after ${after.ms} ms: ${later.slice(0, 300)}`)
    else console.log(`# mid-call: the actor's call of a frozen worker lost after ${silent} s of silence, answered after ${actorViaFrozen.ms} ms; then its next call: ${later}`)
  }
  say(`MC-12 an actor's call of a function whose worker freezes from its first instant is answered Unavailable Unconfirmed at the mid-call bound (${BOUND / 1000} s)`, wrong)
}
{
  const wrong = [], said = shown(json(actorViaSlept.text) ?? actorViaSlept.text)
  if (actorViaSlept.status !== 200 || !said.startsWith(`ok ${SLEEP}`)) wrong.push(`answered ${actorViaSlept.status} after ${actorViaSlept.ms} ms: ${said.slice(0, 300)}`)
  say(`MC-13 an actor's call of a function that sleeps ${SLEEP / 1000} s, live, is never cut`, wrong)
}
// MC-3 (tickets 139 and 163, decision 774 as amended): a router writes nothing for a slow poll; it hands each to its
// sender as it answers, which writes it. In run r2 each router, its poll slow, made the ShemLog it keeps slow polls in:
// a host call that held it 20 s, until its caller's lease lapsed and its live call was fenced; and in run mc-d2 a write
// into a log that was there took about 1 s on a slow server, each slow poll making the next one slow. Here a poll is
// made slow (its inbox's queue held 2.5 s, `hold`, traced), the call must answer, and a slow poll of its inbox must be
// in the logs (golem-server.mjs reads them, `poll-slow-<k>s` for each power of two): MC-11's control, its client
// staying to the end.
const cli = (args) => new Promise((resolve) => execFile("golem", args, { encoding: "utf8", timeout: 60_000 }, (e, out, err) => resolve({ ok: !e, out: `${out ?? ""}${err ?? ""}` })))
{
  // (its call in MC-1's and MC-2's pool inbox and claim agent, made by then: in run mc-d2 a fresh inbox, claim agent
  // and worker took 9 s to 17 s each for Golem to make on a slow server, and the call ended `NotStarted` before its
  // case was made; what is checked here is the router's polls, not Golem's creation)
  const key = (() => { for (let i = 0; ; i++) if (bucket(`mc-${run}-log-${i}`) === bucket(together[0])) return `mc-${run}-log-${i}` })()
  const wrong = [], n = bucket(key), inbox = `ShemInbox("pool-3-${n}")`
  const logs = Array.from({ length: 10 }, (_, i) => `poll-slow-${2 ** i}s`)
  const call = post("fnsleep", { run: `mc-${run}-log`, millis: 12_000, step: 0 }, key, within(ROUTER_BEGIN, 12_000))
  await new Promise((r) => setTimeout(r, 3_000))
  const held = await cli(["agent", "invoke", "-L", "--no-stream", "--trigger", inbox, "hold", "2500"])
  if (!held.ok) wrong.push(`HARNESS: the hold of ${inbox} not sent: ${held.out.replace(/\s+/g, " ").slice(-200)}`)
  const r = await call
  if (r.status !== 200 || json(r.text) !== 12_000) wrong.push(`answered ${r.status} after ${r.ms} ms: ${r.text.slice(0, 200)}`)
  const t0 = Number(r.headers["x-shem-trace-t0"])
  const polls = JSON.parse(r.headers["x-shem-trace"] ?? "[]").reduce((acc, [step, t]) => {
    const m = /^poll (\d+): (asked|answered)( with the end)?/.exec(step)
    if (m) { (acc[m[1]] ??= {})[m[2]] = t; if (m[3]) acc[m[1]].end = true }
    return acc }, {})
  const slowest = Math.max(0, ...Object.values(polls).map((p) => (p.answered ?? 0) - (p.asked ?? 0)))
  if (slowest < 1_000) wrong.push(`HARNESS: no poll took 1 s or more (the slowest ${slowest} ms): the case was not made`)
  if (!Number.isFinite(t0)) wrong.push(`HARNESS: the trace has no t0`)
  else {
    const kept = []
    for (const name of logs) {
      const got = await fetch(`${base}/~log/${name}`, { method: "POST", signal: AbortSignal.timeout(60_000) }).then((x) => x.text()).catch((e) => `${e}`)
      try { for (const e of JSON.parse(got).entries ?? []) if (String(e.agent).includes(`pool-3-${n}"`) && Number(e.at) >= t0) kept.push({ name, at: Number(e.at) - t0, ms: Number(e.text) }) }
      catch { wrong.push(`HARNESS: ShemLog ${name} not read: ${got.slice(0, 200)}`) }
    }
    if (kept.length === 0 && slowest >= 1_000) wrong.push(`no slow poll of ${inbox} reached its log (the slowest ${slowest} ms)`)
  }
  say(`MC-3 a router's slow poll reaches its log, handed to its sender, and the call answers`, wrong)
}
// MC-11 (ticket 163): a router's slow poll reaches its log when its client leaves before the call ends. A router that
// kept its slow polls in memory, to write them once the poll that carries its call's end had answered, lost them when
// its client left first (this check on 750fd8e0): Golem ends a router whose client has left without running its
// finalizers (G53). A router now hands each to its sender as it answers (MC-3). Live mutant `poll-slow-kept-for-later`
// (the keep for later): "the slow poll was lost when its client left". Here a
// router's call of `fnsleep` (LEFT_SLEEP ms) has a poll made slow as MC-3's is: its inbox held LEFT_HOLD ms by an
// awaited `hold`, which returns once the hold is over. The inbox ran no poll for the hold's whole time (its `lastPoll`
// before the hold and after it, each its own time), so the router's poll asked during it waited at least the hold
// less one round of the router's polling (`POLL_MAX`), over `POLL_SLOW`: slow. Once the inbox has run a poll after
// that one (the router asks its next poll only after the slow one has answered, and hands the slow one off as it answers),
// the client leaves. Then the call is watched by its inbox's state until one of its two ends: its slot freed, its
// reader's `close` the router's last word after its end, or its caller taken as gone (`keptUntil`: no poll for
// `CALLER_LEASE`). Either way the slow poll must be in a log `poll-slow-<k>s`, by its inbox's name, at or after the
// call began. Bounds, each a term of the source: the call polled within `REQUEST_BUDGET` (ROUTER_BEGIN: a router's
// call not begun by then is fenced and answered); an end within ROUTER_BEGIN + LEFT_SLEEP (the run's own time, the
// client leaving inside it) + `CALLER_LEASE` (the lease a caller gone lapses by) from the call's start. The wait for
// the poll after the slow one has no derived term: the hang guard covers it (`sayWhileQuiet`, test.sh's `checked`).
{
  const LEFT_SLEEP = 12_000, LEFT_HOLD = 2_500
  const POLL_MAX = bound("POLL_MAX"), POLL_SLOW = bound("POLL_SLOW"), CALLER_LEASE = bound("CALLER_LEASE")
  const key = (() => { for (let i = 0; ; i++) if (bucket(`mc-${run}-left-${i}`) === bucket(together[0])) return `mc-${run}-left-${i}` })()
  const wrong = [], n = bucket(key), inbox = `pool-3-${n}`, handle = `http-${key}`
  const logs = Array.from({ length: 10 }, (_, i) => `poll-slow-${2 ** i}s`)
  const look = () => held(inbox, handle)
  const leave = new AbortController(), t0 = Date.now()
  let answered = false
  const call = fetch(`${base}/fn/fnsleep`, { method: "POST", body: JSON.stringify({ run: `mc-${run}-left`, millis: LEFT_SLEEP, step: 0 }),
    headers: { "content-type": "application/json", "x-shem-test-handle": key }, signal: leave.signal }).then((r) => { answered = true; return `answered ${r.status}` }, (e) => `${e?.name ?? e}`)
  // (its call polled: its slot found, a poll run)
  let h = null
  for (const by = t0 + ROUTER_BEGIN; Date.now() < by; ) { h = await look(); if (h !== null && h.error === undefined && h.lastPoll > 0) break }
  if (h === null || h.error !== undefined || !(h.lastPoll > 0)) wrong.push(`HARNESS: the call was never polled within ROUTER_BEGIN (${ROUTER_BEGIN} ms): ${JSON.stringify(h)}`)
  else {
    const before = h.lastPoll
    const hold = await cli(["agent", "invoke", "-L", "--no-stream", `ShemInbox(${JSON.stringify(inbox)})`, "hold", String(LEFT_HOLD)])
    const after = await look()
    if (!hold.ok) wrong.push(`HARNESS: the hold of ${inbox} failed: ${hold.out.replace(/\s+/g, " ").slice(-200)}`)
    else if (after === null || after.error !== undefined) wrong.push(`HARNESS: the call's slot is gone after the hold: ${JSON.stringify(after)}`)
    else if (after.lastPoll - before < LEFT_HOLD) wrong.push(`HARNESS: the inbox ran a poll during the hold (${after.lastPoll - before} ms between polls, the hold ${LEFT_HOLD} ms): no poll was made slow`)
    else if (LEFT_HOLD - POLL_MAX < POLL_SLOW) wrong.push(`HARNESS: the hold less a round of polling (${LEFT_HOLD - POLL_MAX} ms) is under POLL_SLOW (${POLL_SLOW} ms)`)
    else {
      // (a poll run after the slow one: the slow one has answered, and is handed off)
      let next = after
      while (next !== null && next.error === undefined && next.lastPoll <= after.lastPoll) next = await look()
      if (next === null || next.error !== undefined) wrong.push(`HARNESS: the call's slot was gone, or not read, before a poll after the slow one: ${JSON.stringify(next)}`)
      else if (answered) wrong.push(`HARNESS: the call answered before its client could leave: the case was not made`)
      else {
        leave.abort()
        const leftAt = Date.now() - t0
        console.log(`# mid-call: MC-11's client left ${leftAt} ms in (the slow poll's inbox ran no poll for ${after.lastPoll - before} ms)`)
        // (the call's end, as its inbox shows it: its slot freed, or its caller taken as gone)
        let last = next, end
        const endBy = ROUTER_BEGIN + LEFT_SLEEP + CALLER_LEASE
        for (const by = t0 + endBy; Date.now() < by; ) {
          const x = await look()
          if (x === null) { end = "its slot freed: its router closed it after its end"; break }
          if (x.error === undefined) { last = x; if (x.keptUntil !== undefined) { end = `its caller taken as gone (no poll for ${CALLER_LEASE} ms): its last poll ${x.lastPoll - t0 - leftAt} ms after the client left`; break } }
        }
        if (end === undefined) wrong.push(`the call reached neither end within ROUTER_BEGIN + LEFT_SLEEP + CALLER_LEASE (${endBy} ms) of its start: ${JSON.stringify(last)}`)
        else {
          console.log(`# mid-call: MC-11's call: ${end}; its client heard ${await call}`)
          const kept = []
          for (const name of logs) {
            const got = await fetch(`${base}/~log/${name}`, { method: "POST", signal: AbortSignal.timeout(60_000) }).then((x) => x.text()).catch((e) => `${e}`)
            try { for (const e of JSON.parse(got).entries ?? []) if (String(e.agent).includes(`${inbox}"`) && Number(e.at) >= t0) kept.push({ name, ms: Number(e.text) }) }
            catch { wrong.push(`HARNESS: ShemLog ${name} not read: ${got.slice(0, 200)}`) }
          }
          if (kept.length === 0) wrong.push(`the slow poll was lost when its client left (${end}): no poll of ${inbox} is in a log poll-slow-<k>s`)
          else console.log(`# mid-call: MC-11's slow polls kept: ${kept.map((k) => `${k.ms} ms in ${k.name}`).join(", ")}`)
        }
      }
    }
  }
  say(`MC-11 a router's slow poll reaches its log when its client leaves before the call ends`, wrong)
}
process.exit(failed ? 1 : 0)
