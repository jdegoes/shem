// One call's slice of a pooled agent's oplog (ticket 32, the coordinator's sweep ruling of 2026-12-21; decisions 591 and
// 598): a function's worker, a pool inbox and a timer agent are reused across calls, so their oplogs hold every call
// they served, and a check that reads one must select the call it judges, by the call's own identity (its handle, or
// a mark of its run), never take the first or the last thing of a kind in the whole oplog. Golem runs one invocation
// at a time per agent, so an invocation is an `AgentInvocationStarted` and the next `AgentInvocationFinished` (none
// yet: it runs). Pure, on Golem's REST oplog entries (`{ oplogIndex, entry: { type, timestamp, ... } }`).
//   import { invocations, enclosing, oneCall, handlesOf, after } from "./call-slice.mjs"
//   node scripts/call-slice.mjs --mutants    (its mutants: test.sh's setup part)
// Every lookup that finds nothing says what it looked for (`refusal`), so a check fails at once, naming it.

const START = "AgentInvocationStarted", FINISH = "AgentInvocationFinished"
const typeOf = (e) => e?.entry?.type
const indexOf = (e) => Number(e?.oplogIndex)
/** An entry's text, where a mark or a handle is looked for (its whole entry, as Golem's REST page gives it). */
export const textOf = (e) => JSON.stringify(e?.entry ?? e)
/** A call handle as the router and Shem's providers write it (decision 591): `wf-` (a function call), `http-` (a
 *  router's), and the like, then a UUID. */
export const HANDLE = /\b(?:wf|http|ext|tk|rc)-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/g

/** The agent's invocations, in order: `{ start, finish, entries }`, `finish` undefined for one still running and
 *  `entries` everything from its start to its finish (both included). */
export const invocations = (entries) => {
  const out = []
  let open
  for (const e of entries) {
    if (typeOf(e) === START) { if (open) out.push(open); open = { start: e, finish: undefined, entries: [e] }; continue }
    if (open) open.entries.push(e)
    if (open && typeOf(e) === FINISH) { open.finish = e; out.push(open); open = undefined }
  }
  if (open) out.push(open)
  return out
}
/** The invocation an entry (by its oplog index) falls in: `{ inv }`, or `{ refusal }` where it is in none. */
export const enclosing = (entries, index, what = `entry ${index}`) => {
  const inv = invocations(entries).find((v) => indexOf(v.start) < index && (v.finish === undefined || indexOf(v.finish) > index))
  return inv ? { inv } : { refusal: `${what} is inside no invocation (no ${START} before it without its ${FINISH} between)` }
}
/** The invocations whose start names `mark` (a handle, a run tag). */
export const byMark = (entries, mark) => invocations(entries).filter((v) => textOf(v.start).includes(mark))
/** Exactly one invocation whose start names `mark`: `{ inv }`, or `{ refusal }` for none (named) or more than one (a
 *  duplicate run of one call, which a check of "one run" must catch). `agent` names the oplog in the refusal. */
export const oneCall = (entries, mark, agent = "the agent") => {
  const found = byMark(entries, mark)
  if (found.length === 0) return { refusal: `no invocation of ${agent} names ${mark} (of ${invocations(entries).length} in its oplog)` }
  if (found.length > 1) return { refusal: `${found.length} invocations of ${agent} name ${mark}, not one: at ${found.map((v) => indexOf(v.start)).join(", ")}` }
  return { inv: found[0] }
}
/** The call handles an invocation's start names, in order, each once. */
export const handlesOf = (inv) => [...new Set(textOf(inv.start).match(HANDLE) ?? [])]
/** The entries after the oplog index `index` (a read taken before a call: what that call and any later added). */
export const after = (entries, index) => entries.filter((e) => indexOf(e) > index)

// (its mutants: a synthetic oplog of a pooled agent, an earlier call of another handle, then the call judged)
const mutants = () => {
  const h1 = "wf-00000000-0000-5000-8000-000000000001", h2 = "wf-00000000-0000-5000-8000-000000000002"
  let i = 0
  const e = (type, extra = {}) => ({ oplogIndex: ++i, entry: { type, timestamp: new Date(1_800_000_000_000 + i * 1000).toISOString(), ...extra } })
  const call = (h) => [e(START, { invocation: { functionInput: [{ handle: h }] } }), e("Start"), e("Interrupted"), e("Resumed"), e(FINISH)]
  const create = e("Create"), earlier = call(h2), mine = call(h1)
  const log = [create, ...earlier, ...mine]
  const interrupted = mine[2].oplogIndex
  const cases = [
    // (control: the call judged found by its handle, its interruption inside it, its handle read from its start)
    ["control", () => oneCall(log, h1).inv?.start === mine[0] && enclosing(log, interrupted).inv?.start === mine[0] && handlesOf(enclosing(log, interrupted).inv).join() === h1],
    // (an earlier other call on the same agent: the old whole-oplog counts saw 2 runs; selected by handle, 1)
    ["earlier-other-call", () => oneCall(log, h1).inv !== undefined && invocations(log).length === 2],
    // (a duplicate of the call judged, its own start and finish again: must be caught)
    ["duplicate-call", () => /2 invocations of the agent name/.test(oneCall([...log, ...call(h1)], h1).refusal ?? "")],
    // (the lookup empty: no invocation names the handle; must say what it looked for)
    ["empty-lookup", () => /no invocation of W names wf-0+-0000-5000-8000-000000000009/.test(oneCall(log, "wf-00000000-0000-5000-8000-000000000009", "W").refusal ?? "")],
    // (an entry inside no invocation, the enclosing lookup empty: must say so)
    ["outside-any", () => /inside no invocation/.test(enclosing(log, create.oplogIndex).refusal ?? "")],
    // (a running invocation, no finish yet, still encloses what is after its start)
    ["running", () => { const run = [...log, ...call(h2).slice(0, 3)]; return enclosing(run, run.at(-1).oplogIndex).inv?.finish === undefined }],
    // (after: only what came after a read taken before the call)
    ["after-index", () => after(log, earlier.at(-1).oplogIndex).every((x) => x.oplogIndex > earlier.at(-1).oplogIndex) && after(log, earlier.at(-1).oplogIndex).length === mine.length]
  ]
  let bad = false
  for (const [name, f] of cases) {
    let v
    try { v = f() } catch { v = false }
    console.log(v ? `ok - call-slice ${name === "control" ? "control" : `case ${name}`}` : `not ok - call-slice ${name}`)
    if (!v) bad = true
  }
  process.exit(bad ? 1 : 0)
}
if (process.argv[1]?.endsWith("call-slice.mjs") && process.argv[2] === "--mutants") mutants()
