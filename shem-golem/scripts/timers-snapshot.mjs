// Ticket 32's A.3 on Golem (decision 504): a router-made timer to an actor's method is kept among the actor's own
// timers, in its snapshot, with its id; so an actor recovered from its snapshot still has it, cancels it by its id,
// and fires the other once. The check makes two timers on a fresh `turnonce` actor (src/app.ts) through the router
// (`Trigger-At` on its `bump`), then cuts a later turn of it as rerun-turn.mjs does (its first `bump` of an instance
// spins about 3 s: interrupted once seen running, resumed after CUT), so Golem recovers it from its snapshot, proven by
// its event stream ("loaded snapshot from oplog index <n>", and no "failed to load snapshot", as deletion-replay.mjs's
// DR-5 reads it). Then the first timer's cancel answers `{"cancelled":true}`, and the actor's count, at least
// SCHEDULER_LATE after their time, is 2: the cut `bump` and the second timer's, once; the cancelled one never ran.
// The `timer-id-unkept` mutant (receipt-retention-mutants.mjs: `id` left out of `PendingTimer`, so a loaded timer has
// none) fails it: the cancel answers false and the timer runs (a count of 3).
// Bounds are measured: a control turn of a fresh actor (`T0`, its spin and the round trip) sets the timers' time
// (6 x T0 + CUT + 15 s ahead), and a recovery that ends past it is inconclusive, said so (not ok).
//   node scripts/timers-snapshot.mjs <run>
// SHEM_GOLEM_HTTP (required: scripts/env.mjs), SHEM_GOLEM_DEPLOY_ARGS (default -L). Prints `ok - <name>` or
// `not ok - <name>: ...`; exits non-zero on a failure. Every request and process bounded.
import { need } from "./env.mjs"
import { execFile } from "node:child_process"
import { followLog, ownSignal } from "./creations.mjs"
import { routeOwn } from "./route-own.mjs"
// (router requests bounded net of Golem's creation of their own agents: ticket 494, scripts/route-own.mjs)
followLog()

const run = process.argv[2] ?? String(Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const where = (process.env.SHEM_GOLEM_DEPLOY_ARGS ?? "-L").split(" ").filter(Boolean)
const CUT = 2000, SCHEDULER_LATE = 20_000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const cli = (args) => new Promise((resolve) => execFile("golem", args, { encoding: "utf8", timeout: 60_000 }, (e, out, err) => resolve({ ok: !e, text: `${out}${err}` })))
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
const keyOf = (which) => `arg:{"run":"${run}-ts-${which}"}`
const agentOf = (key) => `ShemTurnonce("${key.replace(/"/g, '\\"')}")`
const path = (key, method) => `${base}/turnonce/${encodeURIComponent(key)}/${method}`
const post = async (url, headers = {}, bound = 60_000) => {
  const began = Date.now()
  const r = await fetch(url, { method: "POST", headers, signal: ownSignal(bound, routeOwn(url)) })
  return { status: r.status, text: await r.text(), ms: Date.now() - began }
}
/** Whether `agent`'s status, through the router's host, reads Running before `until` (`golem agent get`). */
const seenRunning = async (agent, until) => {
  for (; Date.now() < until; await sleep(50)) {
    const g = await cli(["agent", "get", ...where, agent, "--format", "json"])
    if (g.ok && /"status"\s*:\s*"Running"/.test(g.text)) return true
  }
  return false
}

await check("timers-snapshot-kept", async () => {
  // (the control: a fresh actor's first bump, uncut)
  const control = await post(path(keyOf("control"), "bump"), {}, 120_000)
  if (control.status !== 200) throw new Error(`the control's bump answered ${control.status} ${control.text.slice(0, 200)}`)
  const t0 = control.ms
  const key = keyOf("cut"), agent = agentOf(key)
  const due = Date.now() + 6 * t0 + CUT + 15_000
  const timer = async (n) => {
    const r = await post(path(key, "bump"), { prefer: "respond-async", "trigger-at": new Date(due).toISOString(), "idempotency-key": `ts-${run}-${n}` })
    if (r.status !== 202) throw new Error(`timer ${n}: ${r.status} ${r.text.slice(0, 200)}`)
    return JSON.parse(r.text)
  }
  const a = await timer(1), b = await timer(2)
  if (a.timer === b.timer) throw new Error(`one id for both timers: ${a.timer}`)
  // (its event stream, which reports a start from a snapshot; Golem replays recent events to a late subscriber)
  let events = ""
  const stream = execFile("golem", ["agent", "stream", ...where, agent, "--logs-only"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  stream.stdout.on("data", (d) => { events += d }); stream.stderr.on("data", (d) => { events += d })
  try {
    const answer = post(path(key, "bump"), {}, 3 * t0 + CUT).catch((e) => ({ status: 0, text: String(e?.message ?? e) }))
    const running = await seenRunning(agent, Date.now() + t0)
    const i = await cli(["agent", "interrupt", ...where, agent])
    await sleep(CUT)
    const r = await cli(["agent", "resume", ...where, agent])
    const got = await answer
    if (!running) throw new Error(`${agent} was never seen running (in its spin) within ${t0} ms`)
    if (!i.ok || !(r.ok || /is not suspended, interrupted, idle, or retrying/.test(r.text))) throw new Error(`interrupt ${i.ok}, resume ${r.ok}: ${(i.text + r.text).slice(-300)}`)
    if (got.status !== 200 || got.text.trim() !== "1") throw new Error(`the cut bump answered ${got.status} ${got.text.slice(0, 200)}, not 1`)
    for (const until = Date.now() + 30_000; !/loaded snapshot from oplog index \d+/.test(events) && Date.now() < until;) await sleep(250)
  } finally { stream.kill() }
  if (/failed to load snapshot/.test(events)) throw new Error(`the replay from its snapshot diverged: ${events.slice(-600)}`)
  if (!/loaded snapshot from oplog index \d+/.test(events)) throw new Error(`not recovered from a snapshot within 30 s: ${events.slice(-600)}`)
  if (Date.now() > due - 1000) throw new Error(`inconclusive: recovered ${Date.now() - due + 1000} ms too late to cancel before the timers' time (T0 ${t0} ms)`)
  const c = await post(`${path(key, "bump")}/timers/${encodeURIComponent(a.timer)}/cancel`)
  if (c.status !== 200 || JSON.stringify(JSON.parse(c.text)) !== JSON.stringify({ cancelled: true })) throw new Error(`the first timer's cancel after the recovery answered ${c.status} ${c.text.slice(0, 200)}: its id was not kept`)
  await sleep(Math.max(0, due + SCHEDULER_LATE - Date.now()))
  const n = await post(path(key, "count"))
  if (n.status !== 200 || n.text.trim() !== "2") throw new Error(`its count is ${n.status} ${n.text.slice(0, 200)}, ${SCHEDULER_LATE} ms after the timers' time, not 2 (the cut bump and the second timer's, once)`)
})
process.exit(failed ? 1 : 0)
