// The writer's watch, event first (the coordinator's ruling, 2026-12-17; src/watch-pace.ts):
// - watch-event-prompt: a streamed call (`slow.pair`, its end SLOW_MS after its first elements) read to its end by its
//   router, which closes the call's inbox (a slot of a pool inbox, decision 591, named in the router's trace) and tells
//   the actor (`~closed`): the writer's `letGo` for the call reaches the pool inbox within EVENT_PROMPT of the stream's
//   end, though the watch's gap has grown past it by then (SLOW_MS in). Mutant `no-event` (receipt-retention-mutants.mjs:
//   `tellClosed` a no-op): the letGo waits for the watch's next look, the gap in force, past EVENT_PROMPT. The actor's
//   oplog has the `~closed` for the call's handle. With deletion on or off: a slot is freed by its writer's `letGo`.
// - watch-short-untold: a short call (`slow.pair`, SHORT_MS, ending well under `TELL_AFTER`, src/watch-pace.ts's
//   `tellAfter`) read to its end: its reader sends its writer no `~closed` (none for its handle in the actor's oplog
//   within QUIET_MS), so a short call costs its sender what it did without the event. Mutant `always-tell`
//   (receipt-retention-mutants.mjs: the threshold dropped): a `~closed` comes. With deletion on or off.
// - watch-cancel-prompt (deletion on or off): a streamed call (`hangs.drip`) whose caller leaves CANCEL_AT into it: the
//   run is interrupted (the actor's `open` reads 0) within Golem's session cleanup (CLEANUP, when it interrupts the
//   router), the watch's gap in force at the leaving (`gapAt`, at most `WATCH_CAP`) and PROMPT. Golem 1.6.4 interrupts
//   the router without running its finalizers (G53), so the router's own `end` wire never goes, streamed or not: the
//   watch's look is how a dropped call is cancelled (the solo run on 209ef940: 7,626 ms, at 60 s cap). (Its mutant
//   `no-writer-watch` is gone: decision 509 no longer promises this; ticket 101 changes the check.)
// - watch-backoff: a call that never ends (`hangs.hang`) with its caller connected for HOLD_MS: the actor's looks at its
//   router (`get_agent_metadata` naming it, in the actor's oplog) number at most `looksWithin(HOLD_MS)` + SLACK, the
//   backed-off count, not HOLD_MS / ROUTER_SWEEP. Mutant `no-backoff` (receipt-retention-mutants.mjs: the gap kept at
//   `ROUTER_SWEEP`): about HOLD_MS / 600 looks.
// - watch-armed-once (decision 701): one armed look per actor at a time, read from the actor's own state in each of
//   its snapshots (an actor snapshots its whole state after each invocation; the oplog's Snapshot entries): at most one
//   `~watch` timer, and `watchAt` its time (none with none). A long call (`slow.pair`, ARMED_LONG_MS) keeps the watch
//   armed; a second call on the actor (ARMED_SHORT_MS, past `TELL_AFTER`) ends, and its reader tells the actor
//   `~closed`, a look out of turn while the long call's look is armed. Before, that look cleared `watchAt`, left the
//   armed timer, and armed a second, so two looks ran for good, 8 s apart each (head-latency-2's watch-backoff, 34
//   looks). Mutant `closed-clears-watch` (receipt-retention-mutants.mjs: the look out of turn clears `watchAt`): a
//   snapshot with a `~watch` timer and no `watchAt` is named. The overdue path (an arming between the armed look's time
//   and its wake-up) is checked offline, scripts/watch-pace-check.mjs's mutant `watch-armed-overdue`, and here only
//   on watch-backoff's actor, whose snapshots are read the same way.
//   node scripts/watch-events.mjs <run>
import { sayWhileQuiet } from "./said-progress.mjs"
import { need } from "./env.mjs"
import { writeEvidence } from "./evidence.mjs"
import { deleting } from "./deletion.mjs"
import { execFileSync } from "node:child_process"
import { items, methodOf } from "./oplog-items.mjs"
import { gapAt, looksWithin, tellAfter } from "../src/watch-pace.ts"
import { agentGone } from "../src/oplog-page.ts"
// (said every 30 s it prints nothing else, said-progress.mjs)
sayWhileQuiet("watch-events")

const run = Number(process.argv[2] ?? Date.now() % 1_000_000) + 90
const http = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const where = (process.env.SHEM_GOLEM_DEPLOY_ARGS ?? "-L").split(" ").filter(Boolean)
const comp = (() => { const o = execFileSync("golem", ["component", "get", ...where, "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000 }); return JSON.parse(o.slice(o.indexOf("{"))).componentId })()
/** Bounds: the slow stream's pause; a normal end's letGo (a trigger, the actor's turn, its inbox's turn, on a busy
 *  server); how long the hang's caller stays; the looks' slack (the first look's lateness, and a look in flight).
 *  watch-armed-once's: its long call (left before it ends), when its short call goes (the long call's gap by then
 *  4 to 8 s), the short call (past TELL_AFTER), and how long its looks are read after it (two looks at the cap). */
const SLOW_MS = 20_000, EVENT_PROMPT = 5_000, HOLD_MS = 120_000, SLACK = 3, LETGO_SEEN = 60_000, SHORT_MS = 100, QUIET_MS = 10_000,
  CANCEL_AT = 8_000, CLEANUP = 2_000, PROMPT = 1_000, CANCEL_SEEN = 30_000,
  ARMED_LONG_MS = 90_000, ARMED_AFTER = 12_000, ARMED_SHORT_MS = 5_000, ARMED_WATCHED = 20_000
/** The provider's threshold (ROUTER_SWEEP, WATCH_PACE in src/shem-golem.ts). */
const TELL_AFTER = tellAfter(500, 3000)
const closedAt = async (actor, handle) => (await oplog(actor)).filter((e) => e.entry?.type === "AgentInvocationStarted" && JSON.stringify(e.entry).includes("~closed") && JSON.stringify(e.entry).includes(handle))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
/** One armed look at a time (decision 701), read from each of an actor's snapshots: the first that holds more than one
 *  `~watch` timer, or a `watchAt` that is not its one timer's time, named; and how many snapshots held one armed. */
const armedOnce = (entries) => {
  let snapshots = 0, armed = 0
  for (const e of entries) {
    const st = e.entry?.type === "Snapshot" ? e.entry.data?.data?.state : undefined
    if (st === undefined) continue
    snapshots++
    const w = (st.timers ?? []).filter((t) => String(t.wire).includes('"~watch"'))
    const at = (t) => new Date(t).toISOString().slice(11, 23)
    if (w.length > 1) return { bad: `snapshot ${e.oplogIndex} (${e.entry.timestamp}) holds ${w.length} ~watch timers (${w.map((t) => at(t.at)).join(", ")}): two looks armed at once`, snapshots, armed }
    if (w.length === 1 && st.watchAt !== w[0].at) return { bad: `snapshot ${e.oplogIndex} (${e.entry.timestamp}) holds a ~watch timer at ${at(w[0].at)} and watchAt ${st.watchAt === undefined ? "gone" : at(st.watchAt)}: the armed look not its watchAt`, snapshots, armed }
    if (w.length === 0 && st.watchAt !== undefined) return { bad: `snapshot ${e.oplogIndex} (${e.entry.timestamp}) holds watchAt ${at(st.watchAt)} and no ~watch timer`, snapshots, armed }
    if (w.length === 1) armed++
  }
  return { snapshots, armed }
}
let failed = false
const check = async (name, f) => {
  try { await f(); } catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
// (`at`, given: read from its `from` on and moved past what was read, so a pool inbox's long oplog, shared by many calls,
// is read once in all)
const oplog = async (agent, at) => {
  const all = []
  for (let from = at?.from ?? 1; ;) {
    const r = await fetch(`${api}/v1/components/${comp}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${from}`, { headers: auth, signal: AbortSignal.timeout(10_000) })
    if (r.status !== 200) {
      // (an agent not there, read on its whole body: Golem's 400 says "does not exist" past the 200 characters said, G44)
      const text = await r.text()
      throw Object.assign(new Error(`the oplog of ${agent}: ${r.status} ${text.slice(0, 200)}`), { gone: agentGone(r.status, text) })
    }
    const j = await r.json()
    all.push(...items(j.entries))
    if (at !== undefined && j.entries.length > 0) at.from = Math.max(...items(j.entries).map((e) => Number(e.oplogIndex))) + 1
    if (!j.next || j.entries.length === 0) return all
    from = j.next.nextOplogIndex
  }
}

await check("watch-event-prompt", async () => {
  const key = `arg:{"run":${run}}`
  const r = await fetch(`${http}/slow/${encodeURIComponent(key)}/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ millis: SLOW_MS }), signal: AbortSignal.timeout(SLOW_MS + 60_000) })
  const handle = /invoke: sent \((http-[^ ,)"]+)/.exec(r.headers.get("x-shem-trace") ?? "")?.[1]
  const body = await r.text()
  const ended = Date.now()
  if (r.status !== 200) throw new Error(`the call: ${r.status} ${body.slice(0, 300)}`)
  if (handle === undefined) throw new Error(`no handle in the router's trace (is the component traced?): ${r.headers.get("x-shem-trace")}`)
  const pooled = new RegExp(`invoke: sent \\(${handle}, in (pool-3-\\d+)~`).exec(r.headers.get("x-shem-trace") ?? "")?.[1]
  if (pooled === undefined) throw new Error(`no pool inbox for ${handle} in the router's trace: ${r.headers.get("x-shem-trace")}`)
  const inbox = `ShemInbox(${JSON.stringify(pooled)})`
  // (a failed read is kept and said, not taken for "no letGo yet"; a pool inbox gone is a failure: never deleted)
  let letGo, lastRead = "never read"
  const at = { from: 1 }
  for (const by = Date.now() + LETGO_SEEN; letGo === undefined && Date.now() < by; await sleep(500)) {
    const es = await oplog(inbox, at).then((x) => { lastRead = `${x.length} new entries from ${at.from}`; return x }, (e) => {
      if (e?.gone === true) throw new Error(`${inbox} gone: a pool inbox is never deleted`)
      lastRead = String(e?.message ?? e)
      return []
    })
    // (the pool inbox's letGo for this call: its slot names the call's handle)
    letGo = es.find((e) => e.entry?.type === "AgentInvocationStarted" && methodOf(e) === "letGo" && JSON.stringify(e.entry).includes(handle))
  }
  if (letGo === undefined) throw new Error(`no letGo for ${handle} at ${inbox} within ${LETGO_SEEN} ms of the stream's end (its last oplog read: ${lastRead})`)
  const after = Date.parse(letGo.entry.timestamp) - ended
  if (after > EVENT_PROMPT) throw new Error(`the writer's letGo ${after} ms after the stream's end, past ${EVENT_PROMPT} ms: the reader's close did not tell it`)
  const told = await closedAt(`ShemSlow(${JSON.stringify(key)})`, handle)
  if (told.length !== 1) throw new Error(`${told.length} ~closed for ${handle} at its actor, not 1`)
  console.log(`ok - watch-event-prompt: the writer let ${handle}'s slot of ${inbox} go ${after} ms after its stream's end (the watch's gap then about ${Math.round(SLOW_MS / 1000)} s)`)
})

await check("watch-short-untold", async () => {
  const key = `arg:{"run":${run + 1}}`
  const t0 = Date.now()
  const r = await fetch(`${http}/slow/${encodeURIComponent(key)}/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ millis: SHORT_MS }), signal: AbortSignal.timeout(60_000) })
  const handle = /invoke: sent \((http-[^ ,)"]+)/.exec(r.headers.get("x-shem-trace") ?? "")?.[1]
  const body = await r.text()
  const took = Date.now() - t0
  if (r.status !== 200) throw new Error(`the call: ${r.status} ${body.slice(0, 300)}`)
  if (handle === undefined) throw new Error(`no handle in the router's trace (is the component traced?): ${r.headers.get("x-shem-trace")}`)
  if (took >= TELL_AFTER) throw new Error(`inconclusive: the short call took ${took} ms, not under ${TELL_AFTER} ms (a loaded server)`)
  await sleep(QUIET_MS)
  const told = await closedAt(`ShemSlow(${JSON.stringify(key)})`, handle)
  if (told.length > 0) throw new Error(`a call of ${took} ms, under ${TELL_AFTER} ms, told its writer ~closed`)
  console.log(`ok - watch-short-untold: a call of ${took} ms (under ${TELL_AFTER} ms) sent no ~closed`)
})

// (a caller that leaves mid-call: Golem interrupts its router, finalizers unrun (G53), and the watch's look ends the run)
await check("watch-cancel-prompt", async () => {
  const key = `arg:{"run":${run + 3}}`, path = `${http}/hangs/${encodeURIComponent(key)}`
  const gone = new AbortController()
  const began = Date.now()
  const r = await fetch(`${path}/drip`, { method: "POST", signal: gone.signal })
  if (r.status !== 200) throw new Error(`the drip: ${r.status} ${(await r.text()).slice(0, 300)}`)
  const reader = r.body.getReader()
  const first = await reader.read()
  if (first.done) throw new Error("the drip ended before its first element")
  await sleep(CANCEL_AT)
  const left = Date.now()
  gone.abort()
  let open = -1, closedAfter
  for (const by = left + CANCEL_SEEN; open !== 0 && Date.now() < by; await sleep(100)) {
    const o = await fetch(`${path}/open`, { method: "POST", signal: AbortSignal.timeout(10_000) })
    const text = await o.text()
    if (o.status !== 200) throw new Error(`open: ${o.status} ${text.slice(0, 300)}`)
    open = Number(text)
    if (open === 0) closedAfter = Date.now() - left
  }
  if (closedAfter === undefined) throw new Error(`the drip still open ${CANCEL_SEEN} ms after its caller left (${open} open)`)
  const bound = CLEANUP + gapAt(left - began, 500) + PROMPT
  if (closedAfter > bound) throw new Error(`the drip interrupted ${closedAfter} ms after its caller left, past ${bound} ms (Golem's cleanup ${CLEANUP}, the gap in force ${gapAt(left - began, 500)}, ${PROMPT})`)
  console.log(`ok - watch-cancel-prompt: a caller that left ${left - began} ms into its call had it interrupted within ${closedAfter} ms (bound ${bound} ms; deletion ${deleting ? "on" : "off"})`)
})

await check("watch-armed-once", async () => {
  const key = `arg:{"run":${run + 13}}`, agent = `ShemSlow(${JSON.stringify(key)})`
  const pair = async (millis, signal) => {
    const r = await fetch(`${http}/slow/${encodeURIComponent(key)}/pair`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ millis }), signal })
    return { status: r.status, body: await r.text(), handle: /invoke: sent \((http-[^ ,)"]+)/.exec(r.headers.get("x-shem-trace") ?? "")?.[1] }
  }
  const gone = new AbortController()
  const long = pair(ARMED_LONG_MS, gone.signal).catch((e) => e?.name === "AbortError" ? undefined : String(e?.message ?? e))
  // (the long call's watch backed off, its look armed seconds ahead, before the short call ends)
  await sleep(ARMED_AFTER)
  const short = await pair(ARMED_SHORT_MS, AbortSignal.timeout(ARMED_SHORT_MS + 60_000))
  if (short.status !== 200) throw new Error(`the short call: ${short.status} ${short.body.slice(0, 300)}`)
  // (the looks after the ~closed, while the long call is still watched)
  await sleep(ARMED_WATCHED)
  const entries = await oplog(agent)
  gone.abort()
  const early = await long
  if (early !== undefined) throw new Error(`the long call ended before it was left: ${typeof early === "string" ? early : `${early.status} ${early.body.slice(0, 200)}`}`)
  if (short.handle === undefined) throw new Error("no handle in the short call's trace (is the component traced?)")
  // (the look out of turn happened while a look was armed, else the check shows nothing)
  const closed = await closedAt(agent, short.handle)
  if (closed.length !== 1) throw new Error(`${closed.length} ~closed for the short call ${short.handle} at its actor, not 1: no look out of turn`)
  const before = entries.filter((e) => e.entry?.type === "Snapshot" && Number(e.oplogIndex) < Number(closed[0].oplogIndex)).at(-1)
  const armedThen = (before?.entry.data?.data?.state?.timers ?? []).some((t) => String(t.wire).includes('"~watch"'))
  if (!armedThen) throw new Error(`no look armed in the snapshot before the ~closed (${before?.oplogIndex ?? "none"}): the look out of turn came with none armed`)
  const { bad, snapshots, armed } = armedOnce(entries)
  if (bad !== undefined) throw new Error(`${agent}: ${bad}`)
  if (snapshots === 0) throw new Error(`no snapshot of ${agent} read`)
  console.log(`ok - watch-armed-once: one look armed at a time in each of ${agent}'s ${snapshots} snapshots (${armed} armed), across a ~closed out of turn at ${closed[0].oplogIndex}`)
})

await check("watch-backoff", async () => {
  // (its own actor: `run + 12`, a ShemHangs key no other check of the latency part uses. At `run`, it shared
  // router-deleted.mjs's actor (its base is `+ 90` too) and counted that check's looks as its own: window8 and 7c,
  // 26 looks over 21, 7 of them router-deleted's (ticket 32; ticket 120 makes such keys structural). And the looks
  // counted are only those after the actor's oplog index read before the hang is sent. SHEM_WE_CASE, each run after
  // router-deleted, on its actor: `backoff-shared-scoped` (that index kept) must pass, the index alone removing the
  // other check's looks; `backoff-shared-from-start` (counted from 1, the mutant) must fail, as window8 did)
  const shared = process.env.SHEM_WE_CASE === "backoff-shared-scoped" || process.env.SHEM_WE_CASE === "backoff-shared-from-start"
  const key = `arg:{"run":${shared ? run : run + 12}}`, agent = `ShemHangs(${JSON.stringify(key)})`
  const opened = await fetch(`${http}/hangs/${encodeURIComponent(key)}/open`, { method: "POST", signal: AbortSignal.timeout(60_000) })
  if (opened.status !== 200) throw new Error(`the actor not made: open answered ${opened.status} ${(await opened.text()).slice(0, 200)}`)
  await opened.text()
  // (the looks counted are those after the actor's oplog as it is now, before the hang is sent: its own call's only)
  const start = process.env.SHEM_WE_CASE === "backoff-shared-from-start" ? 1 : (await oplog(agent)).reduce((m, e) => Math.max(m, Number(e.oplogIndex) + 1), 1)
  const ac = new AbortController()
  let early
  // (an abort, ours at HOLD_MS, is the expected end; an answer before it, or any other failure, is said)
  const call = (async () => {
    try {
      const r = await fetch(`${http}/hangs/${encodeURIComponent(key)}/hang`, { method: "POST", signal: ac.signal })
      early = `${r.status} ${(await r.text()).slice(0, 200)}`
    } catch (e) { if (e?.name !== "AbortError") early = `failed: ${String(e?.message ?? e)}` }
  })()
  await sleep(HOLD_MS)
  if (early !== undefined) throw new Error(`the hang answered before ${HOLD_MS} ms: ${early}`)
  const entries = await oplog(agent)
  ac.abort()
  await call
  const own = entries.filter((e) => Number(e.oplogIndex) >= start)
  const looks = own.filter((e) => /get_agent_metadata/.test(e.entry?.functionName ?? "") && /ShemHttp\(\)/.test(JSON.stringify(e.entry))).length
  const bound = looksWithin(HOLD_MS, 500) + SLACK
  // (the evidence, ticket 32's R4: each look's time and its gap from the one before, so a gap sequence that starts over
  // shows where; and every entry that is not a host call's (invocations, interruptions, resumes, replays' jumps), what
  // may have started it over; written to SHEM_GOLEM_EVIDENCE, kept with a failed run, and the gaps said with it)
  const lookAt = own.filter((e) => /get_agent_metadata/.test(e.entry?.functionName ?? "") && /ShemHttp\(\)/.test(JSON.stringify(e.entry))).map((e) => ({ i: e.oplogIndex, t: Date.parse(e.entry.timestamp) }))
  const gaps = lookAt.map((l, k) => k === 0 ? 0 : l.t - lookAt[k - 1].t)
  const others = own.filter((e) => !["ImportedFunctionInvoked", "Start", "End", "GrowMemory", "Log", "SpanClosed", "CompletionDelivered"].includes(e.entry?.type ?? "")).map((e) => ({ i: e.oplogIndex, t: e.entry?.timestamp, type: e.entry?.type, fn: e.entry?.functionName ?? e.entry?.invocation?.functionName }))
  if (looks > bound) {
    const at = writeEvidence("watch-backoff", "looks", { agent, start, hold: HOLD_MS, bound, looks: lookAt.map((l, k) => ({ ...l, gap: gaps[k] })), others })
    throw new Error(`${looks} looks at its router in ${HOLD_MS / 1000} s, over ${bound} (the backed-off count): the watch did not back off; gaps ${gaps.join(" ")} ms${at ? `; evidence ${at}` : ""}`)
  }
  if (looks === 0) throw new Error("no look at its router: the call was not watched")
  // (one armed look at a time, decision 701: two looks armed run for good beside each other, 8 s apart each)
  const once = armedOnce(entries)
  if (once.bad !== undefined) throw new Error(`${looks} looks, and ${once.bad}`)
  console.log(`ok - watch-backoff: ${looks} looks at a live router in ${HOLD_MS / 1000} s (at most ${bound}; ${Math.round(HOLD_MS / 600)} without backing off)`)
})
process.exit(failed ? 1 : 0)
