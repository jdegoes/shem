// A turn cut short runs again, and its caller hears the run that was kept, its state applied once: decision 481's
// law on Golem. Golem has no Shem store write a turn could be refused by (an actor's state is its agent's, kept by
// Golem's oplog); what cuts a turn short there is Golem's, and Golem retries the invocation. The check cuts an actor's
// turn (`turnonce.bump`, src/app.ts: it spins about 3 s with no host call in its first turn of an instance, then counts
// one) while it computes: its agent is interrupted (`golem agent interrupt`) once its turn is seen running (its
// status `Running` and its oplog's `deliver` started, not finished: scripts/turn-running.mjs; the status alone was
// also `Running` while Golem initialized the agent, before the turn, ticket 495), and resumed 2 s later.
// Golem recovers the agent from its oplog and runs the turn again. The caller, over the router, must hear 1 (one run),
// a later `count` must be 1 (the state applied once), and the agent's oplog must hold an `Interrupted` and a `Resumed`
// entry made during the cut, inside one invocation of it (a `deliver` begun before the cut and finished after it).
// (A crash is not the cut: `golem agent simulate-crash` leaves no record on the agent, and Golem ignores it on an agent
// computing with no host call; rerun-once.mjs says why. An interruption is the cut Golem records.)
// Bounds are measured beside the check, not fixed: a control turn of a fresh actor, uncut (its spin and the router's
// round trip, `T0`), bounds the cut turn's answer at 3 x T0 + the cut's 2 s (the turn's spin before the cut and its run
// again, with a T0 of slack), so a server slowed by others' runs widens it with it.
//   node scripts/rerun-turn.mjs <run>
// SHEM_GOLEM_HTTP and SHEM_GOLEM_API_URL (required: scripts/env.mjs), SHEM_GOLEM_DEPLOY_ARGS (default -L).
import { need } from "./env.mjs"
import { execFile, execFileSync } from "node:child_process"
import { items } from "./oplog-items.mjs"
import { turnRunning } from "./turn-running.mjs"
import { followLog, ownOf, untilOwn } from "./creations.mjs"
import { agentGone } from "../src/oplog-page.ts"

const run = process.argv[2] ?? String(Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const where = (process.env.SHEM_GOLEM_DEPLOY_ARGS ?? "-L").split(" ").filter(Boolean)
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const comp = execFileSync("golem", ["component", "get", ...where, "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
const main = JSON.parse(comp.slice(comp.indexOf("{"))).componentId
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const cli = (args) => new Promise((resolve) => execFile("golem", args, { encoding: "utf8", timeout: 60_000 }, (e, out, err) => resolve({ ok: !e, text: `${out}${err}` })))
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
/** An agent's whole oplog, through the REST API (`null` if the agent is gone). */
const oplog = async (name) => {
  const all = []
  for (let from = 1; ;) {
    const r = await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(name)}/oplog?count=100&from=${from}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) })
    const text = r.status === 200 ? undefined : await r.text()
    if (r.status !== 200 && agentGone(r.status, text)) return null
    if (r.status !== 200) throw new Error(`reading the oplog of ${name}: ${r.status} ${text.slice(0, 200)}`)
    const j = await r.json()
    all.push(...items(j.entries))
    if (!j.next || j.entries.length === 0) return all
    from = j.next.nextOplogIndex
  }
}
// (the server's log followed from the start, for the cut's wait: scripts/creations.mjs)
followLog()
/** Whether `agent`'s turn is seen running (its status through the REST API and its oplog, looked at every 50 ms:
 *  turn-running.mjs), judged by progress (ticket 495's live row, 2027-01-01: at load 21 to 56 the cut agent's creation
 *  outran the control's whole turn): given up only once the request `url`'s own agents, its router and `agent`, have
 *  logged nothing for `bound` ms (scripts/creations.mjs's `untilOwn`). */
const seenRunning = (agent, url, bound) => untilOwn(`${agent}'s turn seen running`, async () => {
  const m = await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(agent)}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) })
  if (m.status !== 200) { await m.text(); return undefined }
  const { status } = await m.json()
  return status === "Running" && turnRunning(status, (await oplog(agent)) ?? []) ? true : undefined
}, bound, ownOf(url, new RegExp(`^${agent.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`)), 50).then(() => ({ ok: true }), (e) => ({ ok: false, why: String(e?.message ?? e) }))
const keyOf = (which) => `arg:{"run":"${run}-${which}"}`
const agentOf = (key) => `ShemTurnonce("${key.replace(/"/g, '\\"')}")`
/** A method of `turnonce` over the router: its status, its answer (a number), and how long it took. */
const call = async (key, method, bound) => {
  const began = Date.now()
  const r = await fetch(`${base}/turnonce/${encodeURIComponent(key)}/${method}`, { method: "POST", signal: AbortSignal.timeout(bound) })
  const text = await r.text()
  return { status: r.status, value: Number(text), text, ms: Date.now() - began }
}

// (the control: a fresh actor's first turn, uncut, measures the spin and the round trip; its count is 1)
let t0
await check("rerun-turn-control", async () => {
  const key = keyOf("control")
  const got = await call(key, "bump", 120_000)
  if (got.status !== 200 || got.value !== 1) throw new Error(`the control's bump answered ${got.status} ${got.text.slice(0, 200)}`)
  t0 = got.ms
  const n = await call(key, "count", 120_000)
  if (n.status !== 200 || n.value !== 1) throw new Error(`the control's count answered ${n.status} ${n.text.slice(0, 200)}`)
  console.log(`# control turn ${t0} ms`)
})
await check("rerun-turn-cut-once", async () => {
  if (t0 === undefined) throw new Error("no control measured")
  const CUT = 2000
  const bound = 3 * t0 + CUT
  const key = keyOf("cut"), agent = agentOf(key)
  const answer = call(key, "bump", bound).catch((e) => ({ status: 0, value: NaN, text: String(e?.message ?? e), ms: bound }))
  // (cut while it computes: seen running within the control's time, interrupted, resumed after the cut)
  const running = await seenRunning(agent, `${base}/turnonce/${encodeURIComponent(key)}/bump`, t0)
  const began = Date.now()
  const i = await cli(["agent", "interrupt", ...where, agent])
  await sleep(CUT)
  const r = await cli(["agent", "resume", ...where, agent])
  const resumed = r.ok || /is not suspended, interrupted, idle, or retrying/.test(r.text)
  const ended = Date.now()
  const got = await answer
  const wrong = []
  if (!running.ok) wrong.push(`${agent}'s turn was never seen running (in its spin: its deliver started, not finished): ${running.why}`)
  if (!i.ok || !resumed) wrong.push(`interrupt ${i.ok}, resume ${resumed}: ${(i.text + r.text).slice(-300)}`)
  // (one run heard)
  if (got.status !== 200 || got.value !== 1) wrong.push(`its caller heard ${got.status} ${got.text.slice(0, 200)} (within ${bound} ms), not one run's 1`)
  // (its state applied once)
  const n = await call(key, "count", 3 * t0)
  if (n.status !== 200 || n.value !== 1) wrong.push(`its count is ${n.status} ${n.text.slice(0, 200)}, not 1: the turn's state was not applied once`)
  // (the cut, from Golem's records: an interruption and a resume during the cut, inside one invocation)
  const entries = (await oplog(agent)) ?? []
  const time = (e) => Date.parse(e.entry.timestamp)
  const during = entries.filter((e) => (e.entry.type === "Interrupted" || e.entry.type === "Resumed") && time(e) >= began - 1000 && time(e) <= ended + 1000)
  const started = entries.filter((e) => e.entry.type === "AgentInvocationStarted" && e.oplogIndex < (during[0]?.oplogIndex ?? -1)).pop()
  const finishedAfter = entries.find((e) => e.entry.type === "AgentInvocationFinished" && e.oplogIndex > (during[during.length - 1]?.oplogIndex ?? Infinity))
  const finishedBefore = entries.some((e) => e.entry.type === "AgentInvocationFinished" && e.oplogIndex > (started?.oplogIndex ?? Infinity) && e.oplogIndex < (during[0]?.oplogIndex ?? -1))
  if (during.map((e) => e.entry.type).join(",") !== "Interrupted,Resumed") wrong.push(`the oplog of ${agent} has no interruption and resume made during the cut: ${during.map((e) => `${e.oplogIndex} ${e.entry.type}`).join(", ") || "none"}`)
  else if (started === undefined || finishedBefore || finishedAfter === undefined) wrong.push(`the interruption of ${agent} (${during[0].oplogIndex}) is not inside one invocation of it`)
  if (wrong.length > 0) throw new Error(wrong.join("; "))
})
process.exit(failed ? 1 : 0)
