// The Golem checks' judgements of one call in a pooled agent's oplog (ticket 32, the coordinator's sweep ruling of
// 2026-12-21), pure, so that each is checked here on synthetic oplogs against the three mutants the ruling names: an
// earlier other call on the same agent (the judgement passes; the check's form before this commit, kept here as `old`,
// fails), a duplicate of the call judged (it must fail), and an empty lookup (it must fail at once, naming what it
// looked for). Each check imports its judgement from here (scripts/call-slice.mjs selects the call).
//   node scripts/call-judges.mjs --mutants    (test.sh's setup part)
import { after, byMark, enclosing, invocations, oneCall, textOf } from "./call-slice.mjs"
import { runsIn } from "./pool-slots.mjs"

const time = (e) => Date.parse(e.entry.timestamp)
const typeOf = (e) => e?.entry?.type

/**
 * rerun-once.mjs's one run of a cut call on its pooled worker: what is wrong, if anything. `handle`: the call's, read
 * from the worker's claim slot while the call ran (before the cut); `cut`: `{ began, ended }` (this machine's clock,
 * the server's too). The call's one invocation (by its handle) began before the cut and finished after it, and the
 * cut's interruption and resume are inside it.
 */
export const oneRunOf = (entries, handle, cut, agent = "the worker") => {
  if (typeof handle !== "string" || handle === "") return [`no handle for the call: ${agent}'s claim slot held none while it ran`]
  const one = oneCall(entries, handle, agent)
  if (one.refusal) return [one.refusal]
  const { inv } = one
  const wrong = []
  if (!(time(inv.start) < cut.began)) wrong.push(`its run started at ${inv.start.entry.timestamp}, after the cut began (${new Date(cut.began).toISOString()})`)
  if (inv.finish === undefined) wrong.push(`its run (from ${inv.start.oplogIndex}) has not finished, though its end was heard`)
  else if (!(time(inv.finish) > cut.ended)) wrong.push(`its run finished at ${inv.finish.entry.timestamp}, before the cut was made (${new Date(cut.ended).toISOString()})`)
  const during = inv.entries.filter((e) => (typeOf(e) === "Interrupted" || typeOf(e) === "Resumed") && time(e) >= cut.began - 1000 && time(e) <= cut.ended + 1000)
  if (during.map(typeOf).join(",") !== "Interrupted,Resumed") wrong.push(`${agent}'s run of ${handle} (${inv.start.oplogIndex} to ${inv.finish?.oplogIndex ?? "now"}) holds no interruption and resume made during the cut: ${during.map((e) => `${e.oplogIndex} ${typeOf(e)}`).join(", ") || "none"}`)
  return wrong
}
/** rerun-once.mjs's judgement before this commit: the worker's whole oplog, one method invocation and one finished run. */
const oneRunOld = (entries) => {
  const calls = entries.filter((e) => typeOf(e) === "AgentInvocationStarted"), finished = entries.filter((e) => typeOf(e) === "AgentInvocationFinished")
  return calls.length === 1 && finished.length === 1 ? [] : [`the worker's oplog has ${calls.length} method invocations and ${finished.length} finished runs, not one`]
}

/**
 * oplog-page.mjs's call of `bigemit` made by `bigcaller` in its pooled worker W: W's invocation whose start names
 * `mark` (its note's name, `op-<run>`, unique to the run), and in it the one outgoing call (a `wf-` handle W's start
 * does not name: not W's own call), the pool inbox slot holding it, and the one pooled worker named beside it, W's own
 * id aside. `{ handle, slot, worker, inv }`, or `{ refusal }`.
 */
export const outgoingCallOf = (entries, mark, own, agent = "W") => {
  const one = oneCall(entries.filter((e) => e.entry), mark, agent)
  if (one.refusal) return { refusal: one.refusal }
  const { inv } = one
  const mine = new Set(textOf(inv.start).match(WF) ?? [])
  const rest = inv.entries.slice(1).map(textOf).join("\n")
  const handles = [...new Set(rest.match(WF) ?? [])].filter((h) => !mine.has(h))
  if (handles.length !== 1) return { refusal: `${agent}'s run of ${mark} (from ${inv.start.oplogIndex}) names ${handles.length} outgoing call handles, not one: ${handles.join(", ") || "none"}` }
  const handle = handles[0]
  const slot = new RegExp(`(pool-3-\\d+)~[^~]+~\\d+~\\d+~${handle}`).exec(rest)?.[1]
  if (slot === undefined) return { refusal: `no slot of a pool inbox for ${handle} in ${agent}'s run of ${mark}` }
  const ownId = own.replace(/^[^/]*\//, "")
  const workers = [...new Set([...rest.matchAll(/ShemFunction\(\\*"(w-3-\d+-\d+)\\*"\)/g)].map((m) => `ShemFunction("${m[1]}")`))].filter((w) => w !== ownId)
  if (workers.length !== 1) return { refusal: `not one pooled worker for ${handle} in ${agent}'s run of ${mark}: ${workers.join(", ") || "none"}` }
  return { handle, slot, worker: workers[0], inv }
}
/** oplog-page.mjs's judgement before this commit: the first `wf-` handle and every pooled worker in W's whole oplog. */
const outgoingCallOld = (entries, own) => {
  const all = JSON.stringify(entries.filter((e) => e.entry).map((e) => e.entry))
  const handle = WF1.exec(all)?.[0]
  const workers = [...new Set([...all.matchAll(/ShemFunction\(\\*"(w-3-\d+-\d+)\\*"\)/g)].map((m) => `ShemFunction("${m[1]}")`))].filter((w) => w !== own)
  return workers.length === 1 ? { handle, worker: workers[0] } : { refusal: `not one pooled worker for ${handle}: ${workers.join(", ")}` }
}
const WF = /wf-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g
const WF1 = /wf-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/

/** A pooled worker's call's handle, from its claim slot read while the call is held open (decision 598: the worker
 *  is reused, so its id names no call): `{ handle }`, or `{ refusal }` naming what was looked for and what was there.
 *  `fn`: the function the held call must be of; `while`: what holds it, for the refusal. */
export const slotCallOf = (worker, fn, slot, holding) =>
  slot?.call === undefined ? { refusal: `${worker}'s claim slot holds no call (${JSON.stringify(slot)}) while ${holding}` }
    : slot.call.name !== fn ? { refusal: `${worker}'s claim slot holds a call of ${slot.call.name}, not of ${fn}, while ${holding}: ${JSON.stringify(slot.call).slice(0, 200)}` }
      : typeof slot.call.handle !== "string" || slot.call.handle === "" ? { refusal: `${worker}'s claim slot's call of ${fn} has no handle: ${JSON.stringify(slot.call).slice(0, 200)}` }
        : { handle: slot.call.handle }

/** deletion-replay.mjs's DR-13: the run of `steadyops` whose start names `tag`, its two `get-self-metadata` marks (the
 *  run's last two), and the entries between them: `{ between, run }` (`run`: the invocation's entries), or
 *  `{ refusal }` (no run, or fewer than two marks). */
export const steadyRunOf = (entries, tag, agent = "the worker") => {
  const one = oneCall(entries, tag, agent)
  if (one.refusal) return { refusal: one.refusal }
  const fn = (e) => String(e.entry?.functionName ?? e.entry?.function_name ?? "")
  const marks = one.inv.entries.map((e, i) => /self.metadata/.test(fn(e)) ? i : -1).filter((i) => i >= 0)
  // (its two marks are the run's last two such calls, as the check read them on a worker of one call before pooling:
  // the provider may make its own before them)
  if (marks.length < 2) return { refusal: `${agent}'s run of ${tag} (from ${one.inv.start.oplogIndex}) shows ${marks.length} get-self-metadata calls, not its two` }
  return { between: one.inv.entries.slice(marks.at(-2) + 1, marks.at(-1)), run: one.inv.entries }
}
/** DR-13's observation (decisions 685, 690): the other fiber's host call, `generate-idempotency-key`, in a run
 *  `steadyRunOf` read: `{ calls }` its entries in the whole run (whether it was made, in this turn), `{ crossed }` those
 *  between the busy fiber's marks. Reported, not judged: under the default scheduler none crossed (decision 690). */
export const otherCallsOf = ({ between, run }) => {
  const is = (e) => /idempotency.key/.test(String(e.entry?.functionName ?? e.entry?.function_name ?? ""))
  return { calls: run.filter(is), crossed: between.filter(is) }
}
const steadyOld = (entries) => {
  const fn = (e) => String(e.entry?.functionName ?? "")
  const marks = entries.map((e, i) => /self.metadata/.test(fn(e)) ? i : -1).filter((i) => i >= 0)
  return entries.slice(marks.at(-2) + 1, marks.at(-1))
}

/** deletion-replay.mjs's DR-7: the owner's traced line that the release of this call's input slot (`in:<handle>`, a
 *  slot of a pool inbox, decision 591) waits for its one call still under way: `{ line, looked, seen }`, `line`
 *  undefined until it is said; `seen` every release line on the stream, for the failure. */
export const releaseLineOf = (text, handle) => {
  const looked = `the release of ShemInbox("…in:${handle}") waits for 1 call`
  const lines = String(text).split("\n").filter((l) => l.includes("the release of ShemInbox("))
  const line = lines.find((l) => l.includes(`in:${handle}`) && /\) waits for 1 call/.test(l))
  return { line, looked, seen: lines }
}
const releaseLineOld = (text) => /the release of ShemInbox\([^)]*in:wf-[^)]*\) waits for 1 call/.test(text)
/** deletion-replay.mjs's DR-7 setup (decision 712): a call whose reply inbox (its handle's slot) and input slot
 *  (`in:<handle>`) are in two pool inboxes, so that a hold of the input slot's inbox holds nothing of the call's end.
 *  Shared (each name hashed by `poolInboxOf` in src/shem-golem.ts, about 1 in 16), the callee's end queues behind the
 *  hold and the owner's send, the owner hears it only once its send has ended, and its release, waiting for nothing,
 *  never says it waits: the case is not made (the full run on main, 2026-12-23, `wf-14dfdeb9-…`, both in pool-3-5).
 *  `start(k)` starts the `k`th call and gives `{ reply, input }`, the pool inboxes holding its two slots, as read;
 *  `drop(call)` ends one that shares an inbox. Each is started in turn until one is apart, at most `bound`: `{ call,
 *  skipped }`, or a throw naming every one skipped. This chooses the setup; no outcome is retried. */
export const apartCall = async (start, drop, bound) => {
  const shared = []
  for (let k = 0; k < bound; k++) {
    const call = await start(k)
    if (call.reply !== call.input) return { call, skipped: shared.length }
    shared.push(call.input)
    await drop(call)
  }
  throw new Error(`no call of ${bound} had its reply inbox and input slot in two pool inboxes: each shared ${shared.join(", ")}`)
}
// (the setup before decision 712, kept for its offline case: the first call taken, whatever it shares)
const apartCallOld = async (start) => ({ call: await start(0), skipped: 0 })

/** trigger-at.mjs's run of a pooled worker named by `mark` (its argument's run tag): `{ inv }` with whether it has
 *  finished, and whether an `Interrupted` at or after `since` lies inside it; or `{ refusal }`. */
export const runOfMark = (entries, mark, since = undefined, agent = "the worker", { without } = {}) => {
  // (`without`: an invocation whose start also names it is not this run, decision 688: `plan` and the `note` it
  // triggers both name the check's run, and a pooled worker may run both)
  const dropped = without === undefined ? new Set() : new Set(byMark(entries, without).flatMap((v) => v.entries))
  const one = oneCall(entries.filter((e) => !dropped.has(e)), mark, agent)
  if (one.refusal) return { refusal: one.refusal }
  const { inv } = one
  const interrupted = since === undefined ? undefined : inv.entries.some((e) => typeOf(e) === "Interrupted" && time(e) >= since)
  return { inv, finished: inv.finish !== undefined, interrupted }
}
const interruptedOld = (entries, since) => entries.some((e) => typeOf(e) === "Interrupted" && time(e) >= since)

/** router-checks.mjs's and router-unconfirmed.mjs's late start, triggered by hand on the late run's pooled worker:
 *  its run ended, judged by the runs naming the call's handle (`runs`, pool-slots.mjs's runsOf/runsIn): more than
 *  `before` of them (the count read
 *  before the trigger) and the last ended. `{ ended, count }`. The worker going Idle says nothing: it is reused
 *  (decision 598), and may be running another call. */
export const lateRunEnded = (runs, before) => {
  return { ended: runs.length > before && runs.at(-1).ended, count: runs.length }
}

// (the synthetic oplogs: a pooled agent's, an earlier call of another handle, then the call judged)
/** The first value of `kind` in a Golem typed value (an oplog payload's `value`), depth first. */
const firstOf = (v, kind) => {
  if (v === null || typeof v !== "object") return undefined
  if (v.kind === kind) return v
  for (const x of Array.isArray(v) ? v : Object.values(v)) { const f = firstOf(x, kind); if (f !== undefined) return f }
  return undefined
}
/** The promise an own release named, from its await's `End` (the bytes it answered, `ownReleased`'s
 *  `{"released":true,"promise":"<oplog index>"}`), or undefined where the answer is its writer's value. */
export const releasedPromiseOf = (end) => {
  const list = firstOf(end?.entry?.response?.value, "list")
  if (list === undefined) return undefined
  let o
  try { o = JSON.parse(Buffer.from(list.value.elements.map((x) => Number(x.value))).toString("utf8")) } catch { return undefined }
  return o !== null && typeof o === "object" && o.released === true && typeof o.promise === "string" ? o.promise : undefined
}
/** The promise a `complete_promise` completed: its `PromiseId`'s oplog index, from its `Start`'s request. */
export const completedPromiseOf = (start) => {
  const u = firstOf(start?.entry?.request?.value, "u64")
  return u === undefined ? undefined : String(u.value)
}
/** await-dropped.mjs's precondition and order check (ticket 32, the replay hang, 2026-12-23; decisions 692 and 695):
 *  the awaits a worker's own release answered, each `{ invocation, await, promise, complete, end, between }` by oplog
 *  index. An await (`get_promise_result`, whose `Start` names no promise) is its own release's when its `End` answered
 *  the release marker, which names the promise (`releasedPromiseOf`); it is paired with the `complete_promise` of the
 *  same invocation that completed that promise (`completedPromiseOf`), never with another await's. A marker whose
 *  promise no completion of its invocation completed is `unmatched` (await-dropped.mjs fails by name). `between`: the
 *  host calls (`Start`s) after that completion's `End` and before the await's, other code run while the completion
 *  waited to be delivered: run c's had 6 to 10 each, and decision 692's fix, which joins the await right after
 *  completing it, has none (the await's own `Start` not counted). `early`: an await whose `Start` came after its
 *  promise's completion. That is lawful, and reported, not failed (decision 713): the await registered before the
 *  release's mark (decision 707), but its host call starts only once wasm-rquickjs's spawner first polls the import's
 *  future, while `complete_promise` is a synchronous import; the marker's End right after answers it at once, so it
 *  never blocks on a successful release. The hazard is `blockedOwnAwaits`'s. */
export const ownAnsweredAwaits = (entries) => invocations(entries).flatMap((v) => {
  const fnOf = (e) => String(e.entry?.functionName ?? "")
  const at = (e) => Number(e.oplogIndex)
  const endOf = (start) => v.entries.find((e) => e.entry?.type === "End" && Number(e.entry.startIndex) === at(start))
  const completes = v.entries.filter((e) => e.entry?.type === "Start" && fnOf(e) === "golem::api::complete_promise")
  return v.entries.filter((e) => e.entry?.type === "Start" && fnOf(e) === "golem::api::get_promise_result").flatMap((a) => {
    const end = endOf(a)
    const promise = end === undefined ? undefined : releasedPromiseOf(end)
    if (promise === undefined) return []
    const c = completes.find((x) => completedPromiseOf(x) === promise)
    if (c === undefined) return [{ invocation: at(v.start), await: at(a), promise, end: at(end), unmatched: true, between: [] }]
    const cEnd = endOf(c)
    const between = v.entries.filter((e) => e.entry?.type === "Start" && e !== a && at(e) > (cEnd === undefined ? at(c) : at(cEnd)) && at(e) < at(end)).map((e) => `${at(e)} ${fnOf(e)}`)
    return [{ invocation: at(v.start), await: at(a), promise, complete: at(c), end: at(end), between, ...(at(a) > at(c) ? { early: true } : {}) }]
  })
})
/** Whether a `complete_promise`'s End says the host completed it or found it completed (`completed`, a bool, either
 *  way: `completeOwn` takes both as done); undefined, no End, or any other answer is a failed completion (G52). */
const completionDone = (end) => end !== undefined && firstOf(end.entry?.response?.value, "bool") !== undefined
/** await-dropped.mjs's hazard check (decision 713): the awaits (`get_promise_result`) that block, or may. An await is
 *  `blocked` when its invocation has finished and it has no End (left open past its run's end: the hang 692 and 707
 *  rule out), or when its invocation has a failed completion (`completionDone`) and it has no End: an await registered
 *  before its release's mark whose completion failed (G52) blocks on a promise nothing completes, its host call queued
 *  by the spawner (unreachable on Golem 1.6.5, which traps such an invocation: decision 718). Each `{ invocation, await, why }`. */
export const blockedOwnAwaits = (entries) => invocations(entries).flatMap((v) => {
  const fnOf = (e) => String(e.entry?.functionName ?? "")
  const at = (e) => Number(e.oplogIndex)
  const endOf = (start) => v.entries.find((e) => e.entry?.type === "End" && Number(e.entry.startIndex) === at(start))
  const failed = v.entries.filter((e) => e.entry?.type === "Start" && fnOf(e) === "golem::api::complete_promise" && !completionDone(endOf(e)))
  return v.entries.filter((e) => e.entry?.type === "Start" && fnOf(e) === "golem::api::get_promise_result" && endOf(e) === undefined).flatMap((a) =>
    v.finish !== undefined ? [{ invocation: at(v.start), await: at(a), why: `no End, its invocation finished at ${at(v.finish)}` }]
      : failed.length > 0 ? [{ invocation: at(v.start), await: at(a), why: `no End, and its invocation's completion at ${at(failed[0])} failed` }]
      : [])
})
/** The old judge (before decision 695): an await paired with the first completion of its invocation within it, whatever
 *  promise that completed. Kept for the offline cases only, which show it mispairs overlapping awaits. */
const ownAnsweredAwaitsOld = (entries) => invocations(entries).flatMap((v) => {
  const fnOf = (e) => String(e.entry?.functionName ?? "")
  const at = (e) => Number(e.oplogIndex)
  const completes = v.entries.filter((e) => e.entry?.type === "Start" && fnOf(e) === "golem::api::complete_promise")
  return v.entries.filter((e) => e.entry?.type === "Start" && fnOf(e) === "golem::api::get_promise_result").flatMap((a) => {
    const end = v.entries.find((e) => e.entry?.type === "End" && Number(e.entry.startIndex) === at(a))
    if (end === undefined) return []
    const c = completes.find((x) => at(x) > at(a) && at(x) < at(end))
    if (c === undefined) return []
    const cEnd = v.entries.find((e) => e.entry?.type === "End" && Number(e.entry.startIndex) === at(c))
    const between = v.entries.filter((e) => e.entry?.type === "Start" && at(e) > (cEnd === undefined ? at(c) : at(cEnd)) && at(e) < at(end)).map((e) => `${at(e)} ${fnOf(e)}`)
    return [{ await: at(a), complete: at(c), between }]
  })
})
/**
 * trigger-at.mjs's trigger-at-kept (ticket 284): whether a timed call ran at its time, after its caller's run had ended,
 * judged from the two runs' oplogs once both are over, by the server's own times, so no read has to beat the call's
 * time. `planEntries`: the caller's pooled worker's oplog, its run of `plan` found by `mark` without the note's key
 * prefix (decision 688); `noteEntries`: the oplog of the worker the note ran in, its run found by its key `key`, one
 * invocation (a second is a run more than once). `plan` reads its clock inside its run and asks for `delay` after it,
 * so the call's time is at or after the run's start plus `delay`: a note begun before that ran before its time; and a
 * note begun before plan's run finished ran inside its caller's run. What is wrong, if anything.
 */
export const timedRunOf = (planEntries, noteEntries, { mark, key, delay, planAgent = "the caller's worker", noteAgent = "the note's worker" }) => {
  const plan = runOfMark(planEntries, mark, undefined, planAgent, { without: key.replace(/\d+$/, "") })
  if (plan.refusal) return [plan.refusal]
  const note = runOfMark(noteEntries, key, undefined, noteAgent)
  if (note.refusal) return [note.refusal]
  const wrong = []
  if (!plan.finished) return [`${planAgent}'s run of ${mark} (from ${plan.inv.start.oplogIndex}) has not finished`]
  const due = time(plan.inv.start) + delay, began = time(note.inv.start), ended = time(plan.inv.finish)
  if (began < due) wrong.push(`ran before its time: begun at ${note.inv.start.entry.timestamp}, ${due - began} ms before its caller's run's start plus ${delay} ms`)
  if (began < ended) wrong.push(`ran before its caller's run ended: begun at ${note.inv.start.entry.timestamp}, the run finished at ${plan.inv.finish.entry.timestamp}`)
  return wrong
}
/**
 * trigger-at-kept's "once" (ticket 284, the coordinator's ruling of 2026-12-28: no sleep proves no second run comes):
 * whether anything is left that could run the timed call again, from exact state, once its run has ended. A timed call
 * runs only through its timer agent's pending entry (`ShemFunction`'s `run` removes the entry before it dispatches, and
 * a delivery that finds none returns: Golem's scheduler is at-least-once), so `pending`, every timer agent's pending
 * map as `timedLook` answers it, must keep no entry naming the call's key; and the worker it ran in must hold one
 * invocation naming the key, finished, with no queued invocation naming it (as many `PendingAgentInvocation` entries
 * naming it as started ones). Golem's CLI lists no scheduled invocation before it is due (`golem agent`'s commands:
 * an agent's metadata and oplog, and `cancel-invocation` for an enqueued one only; a REST listing unverified; G55: none
 * can be cancelled), so a
 * run scheduled and not yet due is not seen here; it finds no entry and runs nothing. What is wrong, if anything.
 */
export const onceOf = (noteEntries, pending, { key, noteAgent = "the note's worker" }) => {
  const note = runOfMark(noteEntries, key, undefined, noteAgent)
  if (note.refusal) return [note.refusal]
  const wrong = []
  if (!note.finished) wrong.push(`${noteAgent}'s run of ${key} (from ${note.inv.start.oplogIndex}) has not finished`)
  const naming = (type) => noteEntries.filter((e) => typeOf(e) === type && textOf(e).includes(key)).length
  const queued = naming("PendingAgentInvocation") - naming("AgentInvocationStarted")
  if (queued > 0) wrong.push(`${noteAgent} holds ${queued} queued invocation(s) naming ${key}, not started`)
  const kept = pending.filter((p) => String(p.wire).includes(key))
  if (kept.length > 0) wrong.push(`still kept to run again: ${kept.map((p) => `${p.agent} ${p.handle}, at ${new Date(p.at).toISOString()}`).join("; ")}`)
  return wrong
}
/** trigger-at-kept's "once" before: its log counted 4 s after the run ended, which a later second run passes. */
const onceOld = (entriesLogged) => entriesLogged === 2
/** trigger-at-kept's judgement before ticket 284: a read of the note's log raced its time, and failed as too slow when
 *  the read ended past 8.5 s, whatever the call did. */
const timedRunOld = (readEndedAfter) => readEndedAfter > 8500 ? ["too slow to check before its time"] : []
const fixture = () => {
  let i = 0
  const base = 1_800_000_000_000
  const e = (type, at, extra = {}) => ({ oplogIndex: ++i, entry: { type, timestamp: new Date(base + at).toISOString(), ...extra } })
  const call = (h, t0) => [e("AgentInvocationStarted", t0, { invocation: { functionInput: [{ wire: { handle: h } }] } }), e("Start", t0 + 100), e("Interrupted", t0 + 2_000), e("Resumed", t0 + 4_000), e("AgentInvocationFinished", t0 + 9_000)]
  return { e, call, base }
}
const H1 = "wf-00000000-0000-5000-8000-000000000001", H2 = "wf-00000000-0000-5000-8000-000000000002"

export const MUTANTS = {
  "router-late": () => {
    // (the CLI's oplog text: runs, each an INVOKE run naming its wire's handle, and its INVOKE COMPLETED)
    const run = (h, done) => `\n#1:\nINVOKE run wire ${h}\n#2:\nSTART x${done ? "\n#3:\nINVOKE COMPLETED" : ""}`
    const idleOld = (status) => status === "Idle"
    return [
      ["control: the triggered run ended", lateRunEnded(runsIn(run(H1, true), H1), 0).ended === true],
      ["another call running on the reused worker, the late run ended: fixed says ended", lateRunEnded(runsIn(run(H1, true) + run(H2, false), H1), 0).ended === true],
      ["another call running on the reused worker: old (Idle) says not ended", idleOld("Running") === false],
      ["the run before the trigger only (no new run): not ended", lateRunEnded(runsIn(run(H1, true), H1), 1).ended === false],
      ["the new run still running: not ended", lateRunEnded(runsIn(run(H1, true) + run(H1, false), H1), 1).ended === false],
      ["empty lookup (no run names the handle): not ended, count 0", (() => { const r = lateRunEnded(runsIn(run(H2, true), H1), 0); return r.ended === false && r.count === 0 })()]
    ]
  },
  "trigger-at": () => {
    const { e, base } = fixture()
    const runOf = (mark, t0, cut) => [e("AgentInvocationStarted", t0, { invocation: { functionInput: [{ argument: { run: mark, n: 2 } }] } }), e("Start", t0 + 10), ...(cut ? [e("Interrupted", t0 + 100), e("Resumed", t0 + 200)] : []), e("AgentInvocationFinished", t0 + 4_000)]
    // (another call on the reused worker, interrupted after `since`: the old judgement takes its interruption for run b's)
    const mine = runOf("9-b", 1_000, false), other = runOf("other-x", 2_000, true)
    const log = [e("Create", 0), ...mine, ...other]
    const since = base + 1_050
    return [
      ["control: run b interrupted inside its run", runOfMark([e("Create", 0), ...runOf("9-b", 1_000, true)], "9-b", since).interrupted === true],
      ["another call interrupted after since: fixed says run b was not", runOfMark(log, "9-b", since).interrupted === false],
      ["another call interrupted after since: old says it was", interruptedOld(log, since)],
      ["duplicate of run b: caught", /2 invocations of the worker name 9-b/.test(runOfMark([...log, ...runOf("9-b", 9_000, true)], "9-b", since).refusal ?? "")],
      ["empty lookup: names the mark", /no invocation of the worker names 9-c/.test(runOfMark(log, "9-c", since).refusal ?? "")],
      ["the caller's run finished, though its worker went on to another call", runOfMark([e("Create", 0), ...mine, ...other.slice(0, 2)], "9-b").finished === true],
      // (decision 688: `plan` (its input names 9-b) and the `note` it triggers (9-b, and its key tk-9-b-2) on one worker)
      ...(() => {
        const plan = runOf("9-b", 1_000, false), note = [e("AgentInvocationStarted", 3_000, { invocation: { functionInput: [{ argument: { wire: '{"name":"note","argument":{"run":"9-b","n":2},"key":"tk-9-b-2"}' } }] } }), e("Interrupted", 3_100), e("Resumed", 3_200), e("AgentInvocationFinished", 3_300)]
        const both = [e("Create", 0), ...plan, ...note]
        return [
          ["plan and note on one worker: the old mark finds two", /2 invocations of the worker name 9-b/.test(runOfMark(both, "9-b", since).refusal ?? "")],
          ["plan and note on one worker: note's run by its key, interrupted", runOfMark(both, "tk-9-b-2", since).interrupted === true],
          ["plan and note on one worker: plan's run without note's key, finished and not interrupted", (() => { const r = runOfMark(both, "9-b", since, "the worker", { without: "tk-9-b-" }); return r.finished === true && r.interrupted === false })()]
        ]
      })(),
      // (ticket 284: the timed run judged from the two oplogs, `timedRunOf`; plan's run from 1 s to 5 s, delay 9 s)
      ...(() => {
        const planLog = [e("Create", 0), ...runOf("9-b", 1_000, false)]
        const noteAt = (t0) => [e("AgentInvocationStarted", t0, { invocation: { functionInput: [{ argument: { wire: '{"name":"note","argument":{"run":"9-b","n":2},"key":"tk-9-b-2"}' } }] } }), e("AgentInvocationFinished", t0 + 100)]
        const o = { mark: "9-b", key: "tk-9-b-2", delay: 9_000 }
        const late = [e("Create", 0), ...noteAt(10_500)]
        return [
          ["timed: control, begun after its time and its caller's end", timedRunOf(planLog, late, o).length === 0],
          ["timed: the same run, read slowly: old refuses it as too slow", timedRunOld(8_824).length === 1],
          ["timed: begun at once (its time ignored): before its time", timedRunOf(planLog, [e("Create", 0), ...noteAt(5_100)], o).some((w) => w.startsWith("ran before its time"))],
          ["timed: begun past its time but inside its caller's run: before its caller's end", timedRunOf([e("Create", 0), ...runOf("9-b", 1_000, false).map((x) => x.entry.type === "AgentInvocationFinished" ? { ...x, entry: { ...x.entry, timestamp: new Date(base + 12_000).toISOString() } } : x)], late, o).some((w) => w.startsWith("ran before its caller's run ended"))],
          ["timed: run twice: caught", /2 invocations of the note's worker name tk-9-b-2/.test(timedRunOf(planLog, [...late, ...noteAt(11_000)], o).join(";"))],
          ["timed: never run: names its key", /no invocation of the note's worker names tk-9-b-2/.test(timedRunOf(planLog, [e("Create", 0)], o).join(";"))],
          ["timed: its caller's run unfinished: said", timedRunOf([e("Create", 0), ...runOf("9-b", 1_000, false).slice(0, 2)], late, o).some((w) => /has not finished/.test(w))],
          // (its "once", `onceOf`: nothing left that could run it again)
          ["once: control, nothing left", onceOf(late, [{ agent: "ShemFunction(\"timers-3\")", handle: "ft-t-other", at: base, wire: '{"key":"tk-9-c-1"}' }], o).length === 0],
          ["once: a second run kept to come later: still kept", onceOf(late, [{ agent: "ShemFunction(\"timers-3\")", handle: "ft-t-late", at: base + 16_000, wire: '{"name":"note","key":"tk-9-b-2"}' }], o).some((w) => w.startsWith("still kept to run again"))],
          ["once: the same, its log counted 4 s on: old passes it", onceOld(2)],
          ["once: a second delivery queued on its worker: queued", (() => { const pend = (t) => e("PendingAgentInvocation", t, { invocation: { functionInput: [{ argument: { wire: '{"key":"tk-9-b-2"}' } }] } }); return onceOf([e("Create", 0), pend(10_400), ...noteAt(10_500), pend(11_000)], [], o) })().some((w) => /queued invocation/.test(w))],
          ["once: its pending entry started: nothing queued", onceOf([e("Create", 0), e("PendingAgentInvocation", 10_400, { invocation: { functionInput: [{ argument: { wire: '{"key":"tk-9-b-2"}' } }] } }), ...noteAt(10_500)], [], o).length === 0],
          ["once: its run not finished: said", onceOf([e("Create", 0), noteAt(10_500)[0]], [], o).some((w) => /has not finished/.test(w))],
          ["once: run twice: caught", /2 invocations of the note's worker name tk-9-b-2/.test(onceOf([...late, ...noteAt(11_000)], [], o).join(";"))]
        ]
      })()
    ]
  },
  "dr-7": () => {
    const say = (h) => `[INFO] the release of ShemInbox("pool-3-5~inc~2~9~in:${h}") waits for 1 call still under way`
    const earlier = say(H2), mine = say(H1)
    return [
      ["control: this call's line found", releaseLineOf(`x\n${mine}\n`, H1).line === mine],
      ["an earlier call's line replayed on the pooled owner's stream: fixed does not take it", releaseLineOf(`${earlier}\n`, H1).line === undefined],
      ["an earlier call's line: old takes it", releaseLineOld(`${earlier}\n`)],
      ["empty: nothing found, the failure names what it looked for and what it saw", (() => { const r = releaseLineOf(`${earlier}\n`, H1); return r.looked.includes(`in:${H1}`) && r.seen.length === 1 })()]
    ]
  },
  "dr-7-apart": async () => {
    // (calls whose two slots are in the pool inboxes `pairs` lists in turn; `dropped` each one ended as shared)
    const of = (pairs) => {
      const dropped = []
      return { dropped, start: async (k) => ({ k, reply: `ShemInbox("pool-3-${pairs[k][0]}")`, input: `ShemInbox("pool-3-${pairs[k][1]}")` }), drop: async (c) => { dropped.push(c.k) } }
    }
    const apart = of([[4, 5]]), once = of([[5, 5], [2, 5]]), always = of([[5, 5], [7, 7], [1, 1]])
    const first = await apartCall(apart.start, apart.drop, 3), second = await apartCall(once.start, once.drop, 3)
    const none = await apartCall(always.start, always.drop, 3).then(() => undefined, (e) => String(e?.message ?? e))
    const old = await apartCallOld(of([[5, 5]]).start)
    return [
      ["control: a call apart at once is taken, none skipped or ended", first.call.k === 0 && first.skipped === 0 && apart.dropped.length === 0],
      ["the first call shares pool-3-5: it is ended, and the second, apart, taken", second.call.k === 1 && second.skipped === 1 && once.dropped.join() === "0"],
      ["every call shares, to the bound: a throw naming each, every one ended", /no call of 3 .*pool-3-5.*pool-3-7.*pool-3-1/.test(none ?? "") && always.dropped.join() === "0,1,2"],
      ["the setup before decision 712 (mutant selection-dropped): it takes the call that shares", old.call.reply === old.call.input]
    ]
  },
  "await-dropped": () => {
    const { e } = fixture()
    const fn = (name, t, extra = {}) => e("Start", t, { functionName: name, ...extra })
    const u8 = (str) => ({ kind: "list", value: { elements: [...Buffer.from(str)].map((b) => ({ kind: "u8", value: b })) } })
    // (an await's End answering `bytes`, as Golem records it: an option of a list of u8)
    const endOf = (start, t, answered) => e("End", t, { startIndex: start.oplogIndex, ...(answered === undefined ? {} : { response: { value: { kind: "record", value: { fields: [{ kind: "option", value: { inner: u8(answered) } }] } } } }) })
    const marker = (idx) => JSON.stringify({ released: true, promise: String(idx) })
    // (a completion of the promise made at oplog index `idx`, its request's PromiseId as Golem records it)
    const promiseId = (idx) => ({ kind: "record", value: { fields: [{ kind: "record", value: { fields: [{ kind: "string", value: 'ShemFunction("w-3-0-0")' }] } }, { kind: "u64", value: idx }] } })
    const complete = (t, idx) => fn("golem::api::complete_promise", t, { request: { value: { kind: "record", value: { fields: [promiseId(idx)] } } } })
    const plain = (name, t) => fn(name, t)
    // (run c's shape, fixed: an await, its run's own release of it, then the await's End right after)
    const inv1 = e("AgentInvocationStarted", 0), aw = plain("golem::api::get_promise_result", 10), done = complete(20, 7), doneEnd = endOf(done, 21), end = endOf(aw, 30, marker(7)), fin1 = e("AgentInvocationFinished", 40)
    const found = ownAnsweredAwaits([inv1, aw, done, doneEnd, end, fin1])
    // (an await its writer answered: its End holds the writer's value, not the marker)
    const inv2 = e("AgentInvocationStarted", 100), aw2 = plain("golem::api::get_promise_result", 110), done2 = complete(115, 9), end2 = endOf(aw2, 120, JSON.stringify({ t: "end" })), fin2 = e("AgentInvocationFinished", 140)
    // (an await never answered)
    const inv3 = e("AgentInvocationStarted", 200), aw3 = plain("golem::api::get_promise_result", 210), done3 = complete(220, 11), fin3 = e("AgentInvocationFinished", 230)
    // (a delivery truly left to scheduling: another host call between the completion's End and the await's)
    const inv4 = e("AgentInvocationStarted", 300), aw4 = plain("golem::api::get_promise_result", 310), done4 = complete(320, 13), done4End = endOf(done4, 321), other = plain("golem::api::get_self_metadata", 322), otherEnd = endOf(other, 323), end4 = endOf(aw4, 330, marker(13))
    const late = ownAnsweredAwaits([inv4, aw4, done4, done4End, other, otherEnd, end4])
    // (two overlapping awaits released in turn, each delivered right after its own completion: releaseOwn's order)
    const inv5 = e("AgentInvocationStarted", 400), a5 = plain("golem::api::get_promise_result", 410), b5 = plain("golem::api::get_promise_result", 411)
    const ca5 = complete(420, 15), ca5End = endOf(ca5, 421), a5End = endOf(a5, 422, marker(15)), cb5 = complete(423, 17), cb5End = endOf(cb5, 424), b5End = endOf(b5, 425, marker(17))
    const pair = [inv5, a5, b5, ca5, ca5End, a5End, cb5, cb5End, b5End]
    const paired = ownAnsweredAwaits(pair), pairedOld = ownAnsweredAwaitsOld(pair)
    // (a marker naming a promise no completion of its invocation completed)
    const inv6 = e("AgentInvocationStarted", 500), aw6 = plain("golem::api::get_promise_result", 510), done6 = complete(520, 19), done6End = endOf(done6, 521), end6 = endOf(aw6, 530, marker(21))
    const stray = ownAnsweredAwaits([inv6, aw6, done6, done6End, end6])
    // (an await started after its promise's completion: the canceller's late start, before decision 707)
    const inv7 = e("AgentInvocationStarted", 600), done7 = complete(610, 23), done7End = endOf(done7, 611), aw7 = plain("golem::api::get_promise_result", 612), end7 = endOf(aw7, 613, marker(23))
    const early = ownAnsweredAwaits([inv7, done7, done7End, aw7, end7])
    // (decision 713: a completion's End as Golem records it, `completed: true`; one that failed (G52) has another answer
    // or none. A failed completion, then the await registered before it with no End: what a failure handed to the code would leave, decision 718)
    const okEnd = (start, t) => e("End", t, { startIndex: start.oplogIndex, response: { value: { kind: "record", value: { fields: [{ kind: "bool", value: true }] } } } })
    const inv8 = e("AgentInvocationStarted", 700), aw8 = plain("golem::api::get_promise_result", 710), done8 = complete(720, 25), done8End = e("End", 721, { startIndex: done8.oplogIndex, response: { value: { kind: "variant", value: { case: "error" } } } })
    const hung = blockedOwnAwaits([inv8, aw8, done8, done8End])
    const inv9 = e("AgentInvocationStarted", 800), done9 = complete(810, 27), done9End = okEnd(done9, 811), aw9 = plain("golem::api::get_promise_result", 812), end9 = endOf(aw9, 813, marker(27)), fin9 = e("AgentInvocationFinished", 820)
    const lawful = [inv9, done9, done9End, aw9, end9, fin9]
    const inv10 = e("AgentInvocationStarted", 900), done10 = complete(910, 29), done10End = okEnd(done10, 911), aw10 = plain("golem::api::get_promise_result", 912)
    return [
      ["run c's shape: one, paired with its own completion", found.length === 1 && found[0].await === aw.oplogIndex && found[0].complete === done.oplogIndex && found[0].promise === "7" && found[0].end === end.oplogIndex],
      ["delivered at once after its completion: nothing between", found.length === 1 && found[0].between.length === 0],
      ["another host call before its delivery (left to scheduling): named between", late.length === 1 && late[0].between.length === 1 && late[0].between[0].endsWith("golem::api::get_self_metadata")],
      ["an await its writer answered: none", ownAnsweredAwaits([inv2, aw2, done2, end2, fin2]).length === 0],
      ["an await never answered: none", ownAnsweredAwaits([inv3, aw3, done3, fin3]).length === 0],
      ["two overlapping awaits released in turn: each paired with its own completion, nothing between", paired.length === 2 && paired[0].complete === ca5.oplogIndex && paired[1].complete === cb5.oplogIndex && paired.every((x) => x.between.length === 0)],
      ["two overlapping awaits released in turn: the old judge mispairs the second", pairedOld.length === 2 && pairedOld[1].complete === ca5.oplogIndex && pairedOld[1].between.length > 0],
      ["a marker whose promise no completion completed: unmatched", stray.length === 1 && stray[0].unmatched === true && stray[0].promise === "21"],
      ["an await started after its promise's completion: early", early.length === 1 && early[0].early === true && early[0].promise === "23"],
      ["an early await answered by its marker at once (decision 713, lawful): early, nothing between, not blocked", (() => { const a = ownAnsweredAwaits(lawful); return a.length === 1 && a[0].early === true && a[0].between.length === 0 && blockedOwnAwaits(lawful).length === 0 })()],
      ["an await with no End whose invocation's completion failed (G52): blocked, as a failure handed to the code would leave it", hung.length === 1 && hung[0].await === aw8.oplogIndex && /completion at \d+ failed/.test(hung[0].why)],
      ["an await with no End in a finished invocation: blocked", (() => { const b = blockedOwnAwaits([inv3, aw3, done3, fin3]); return b.length === 1 && /invocation finished/.test(b[0].why) })()],
      ["an await with no End yet, its completion done and its invocation running: not blocked", blockedOwnAwaits([inv10, done10, done10End, aw10]).length === 0],
      ["run c's shape: not blocked", blockedOwnAwaits([inv1, aw, done, doneEnd, end, fin1]).length === 0],
      ["an await started before its completion: not early", found[0]?.early === undefined && paired.every((x) => x.early === undefined)],
      ["empty oplog: none", ownAnsweredAwaits([]).length === 0]
    ]
  },
  "dr-13": () => {
    const { e } = fixture()
    const key = () => e("ImportedFunctionInvoked", 0, { functionName: "golem::api::host::generate-idempotency-key" })
    const mark = () => e("ImportedFunctionInvoked", 0, { functionName: "golem::api::host::get-self-metadata" })
    // (a run: its start, its marks, the other fiber's call `at` "after" its second mark, "between" them, or "none")
    const runOf = (tag, at = "after") => [e("AgentInvocationStarted", 0, { invocation: { functionInput: [{ argument: { n: 9, tag } }] } }),
      mark(), ...(at === "between" ? [key()] : []), e("ImportedFunctionInvoked", 0, { functionName: "monotonic-clock::wait-for" }),
      mark(), ...(at === "after" ? [key()] : []), e("AgentInvocationFinished", 0)]
    const judged = (log, tag) => { const got = steadyRunOf(log, tag); return got.refusal ? got : otherCallsOf(got) }
    // (another call between this run's marks on a reused worker can never be: one invocation at a time. The old
    // judgement's failure was a later run's marks, or a run of another function with one mark, paired with this one's)
    const mine = runOf("dr13-1"), later = [e("AgentInvocationStarted", 0, { invocation: { functionInput: [{ argument: { other: 1 } }] } }), key(), mark(), e("AgentInvocationFinished", 0)]
    const earlier = runOf("dr13-0", "between")
    const log = [e("Create", 0), ...earlier, ...mine, ...later]
    return [
      ["control: the other fiber's call after the second mark: made, not crossed", (() => { const j = judged([e("Create", 0), ...mine], "dr13-1"); return j.calls.length === 1 && j.crossed.length === 0 })()],
      ["earlier and later other calls: fixed reads this run only, nothing crossed", (() => { const j = judged(log, "dr13-1"); return j.calls.length === 1 && j.crossed.length === 0 })()],
      ["later other call with one mark: old pairs it with this run's", steadyOld(log).length > 0],
      ["duplicate of this run: caught", /2 invocations of the worker name dr13-1/.test(steadyRunOf([...log, ...runOf("dr13-1")], "dr13-1").refusal ?? "")],
      ["empty lookup: fails naming the tag", /no invocation of the worker names dr13-9/.test(steadyRunOf(log, "dr13-9").refusal ?? "")],
      ["the default-scheduler mutant's run (the other fiber's call between the marks): crossed", judged(runOf("dr13-2", "between"), "dr13-2").crossed.length === 1],
      ["the other fiber's call never made: the premise fails", judged(runOf("dr13-3", "none"), "dr13-3").calls.length === 0],
      ["a wait-for between the marks alone (an explicit sleep of another fiber's) crosses nothing", judged(runOf("dr13-4", "after"), "dr13-4").crossed.length === 0]
    ]
  },
  "slot-call": () => {
    const w = 'ShemFunction("w-3-1-2")'
    const held = { gen: 3, call: { name: "hbgen", handle: H1, began: 1 } }
    return [
      ["control: the held call's handle", slotCallOf(w, "hbgen", held, "it waits").handle === H1],
      ["the worker's name taken as the handle (the old genHeld): not a handle", /\("(.*)"\)$/.exec(w)?.[1] !== H1],
      ["empty slot: fails naming the worker and what holds the call", /w-3-1-2"\)'s claim slot holds no call .* while it waits/.test(slotCallOf(w, "hbgen", { gen: 3 }, "it waits").refusal ?? "")],
      ["another function's call (an earlier other call's slot reused): fails", /holds a call of price, not of hbgen/.test(slotCallOf(w, "hbgen", { gen: 4, call: { name: "price", handle: H2 } }, "it waits").refusal ?? "")]
    ]
  },
  "oplog-page": () => {
    const { e } = fixture()
    const own = 'ShemFunction("w-3-0-0")'
    const H0 = "wf-00000000-0000-5000-8000-0000000000a0", H0b = "wf-00000000-0000-5000-8000-0000000000b0"
    // (a run of bigcaller: its start names its note and its own call; then its call of bigemit, a slot and a worker)
    const runOf = (mark, ownH, outH, slotN, worker) => [
      e("AgentInvocationStarted", 0, { invocation: { functionInput: [{ wire: { handle: ownH, argument: { name: mark } } }] } }),
      e("Start", 0, { request: { to: `ShemInbox("pool-3-${slotN}~inc~3~7~${outH}")`, run: `ShemFunction(\\"${worker}\\")`, handle: outH } }),
      e("End", 0), e("AgentInvocationFinished", 0)]
    const earlier = runOf("op-1", H2, H0b, 4, "w-3-5-5"), mine = runOf("op-2", H1, H0, 9, "w-3-2-0").slice(0, 3)
    const log = [e("Create", 0), ...earlier, ...mine]
    const alone = [log[0], ...mine]
    const twoWorkers = [...log.slice(0, -1), e("Start", 0, { request: { run: 'ShemFunction(\\"w-3-7-1\\")', handle: H0 } }), log.at(-1)]
    const fixed = outgoingCallOf(log, "op-2", own)
    return [
      ["control (alone: fixed and old agree)", outgoingCallOf(alone, "op-2", own).worker === 'ShemFunction("w-3-2-0")' && outgoingCallOld(alone, own).worker === 'ShemFunction("w-3-2-0")'],
      ["earlier other call: fixed finds this run's call", fixed.handle === H0 && fixed.slot === "pool-3-9" && fixed.worker === 'ShemFunction("w-3-2-0")'],
      ["earlier other call: old fails", outgoingCallOld(log, own).refusal !== undefined],
      ["a second worker under this run's handle: caught", /not one pooled worker for wf-0+-0000-5000-8000-0000000000a0/.test(outgoingCallOf(twoWorkers, "op-2", own).refusal ?? "")],
      ["duplicate of this run: caught", /2 invocations of W name op-2/.test(outgoingCallOf([...log, ...runOf("op-2", H1, H0, 9, "w-3-2-0")], "op-2", own).refusal ?? "")],
      ["empty lookup: fails naming the mark", /no invocation of W names op-3/.test(outgoingCallOf(log, "op-3", own).refusal ?? "")]
    ]
  },
  "rerun-once": () => {
    const { e, call, base } = fixture()
    const create = e("Create", 0), earlier = call(H2, 1_000), mine = call(H1, 20_000)
    const cut = { began: base + 21_500, ended: base + 24_500 }
    const log = [create, ...earlier, ...mine]
    const alone = [create, ...mine]
    const dup = [...log, ...call(H1, 40_000)]
    return [
      ["control (alone: fixed and old pass)", oneRunOf(alone, H1, cut).length === 0 && oneRunOld(alone).length === 0],
      ["earlier other call: fixed passes", oneRunOf(log, H1, cut).length === 0],
      ["earlier other call: old fails", oneRunOld(log).length > 0],
      ["duplicate of the call: fixed fails", /2 invocations of the worker name/.test(oneRunOf(dup, H1, cut).join(";"))],
      ["empty lookup, no handle: fails naming the claim slot", /claim slot held none/.test(oneRunOf(log, undefined, cut).join(";"))],
      ["empty lookup, no invocation names it: fails naming it", /no invocation of the worker names wf-0+-0000-5000-8000-000000000009/.test(oneRunOf(log, "wf-00000000-0000-5000-8000-000000000009", cut).join(";"))],
      ["the interruption in the earlier call only: fails", oneRunOf([create, ...earlier, ...call(H1, 20_000).filter((x) => !/Interrupted|Resumed/.test(x.entry.type))], H1, { began: base + 2_500, ended: base + 5_500 }).length > 0]
    ]
  }
}

const main = async () => {
  const only = process.argv.slice(3)
  let bad = false
  for (const [check, cases] of Object.entries(MUTANTS)) {
    if (only.length > 0 && !only.includes(check)) continue
    let got
    try { got = await cases() } catch (err) { got = [[`threw ${String(err?.message ?? err)}`, false]] }
    for (const [name, ok] of got) { console.log(`${ok ? "ok" : "not ok"} - call-judges ${check}: ${name}`); if (!ok) bad = true }
  }
  process.exit(bad ? 1 : 0)
}
if (process.argv[1]?.endsWith("call-judges.mjs") && process.argv[2] === "--mutants") main()
export { after, byMark, enclosing, invocations }
