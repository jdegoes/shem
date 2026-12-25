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
// Live mutant `mid-call-unbounded` (scripts/receipt-retention-mutants.mjs: `writerLost` never fires): MC-1 answers
// only once the freeze ends, 200, "the frozen call was not taken as lost". The offline rule's own cases and mutants
// are scripts/mid-call-check.mjs's (setup part).
//   node scripts/mid-call.mjs <run>
import { need } from "./env.mjs"
import { execFile } from "node:child_process"

const run = process.argv[2] ?? String(Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const BOUND = 60_000 + 8_000
const FREEZE = BOUND + 40_000
const SLEEP = BOUND + 12_000
/** How much later than the bound the inbox may take its writer for lost: the router polls the inbox at most every
 *  `POLL_MAX` (250 ms) while its call runs, and each poll is judged as of its own time; a poll's round trip on a server
 *  running nothing else is well under a second (leases.mjs's SLACK, 2.5 s, for the same kind of judgment). */
const SLACK = 2_500
let failed = false
const say = (name, wrong) => { if (wrong.length === 0) console.log(`ok - ${name}`); else { failed = true; console.log(`not ok - ${name}: ${wrong.join("; ")}`) } }
const post = async (fn, body) => {
  const t = Date.now()
  const r = await fetch(`${base}/fn/${fn}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(FREEZE + 60_000) })
  return { status: r.status, text: await r.text(), ms: Date.now() - t, headers: Object.fromEntries(r.headers) }
}
const json = (t) => { try { return JSON.parse(t) } catch { return undefined } }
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

const [frozen, slept] = await Promise.all([post("fnfreeze", { ms: FREEZE }), post("fnsleep", { run: `mc-${run}`, millis: SLEEP, step: 0 })])
{
  const wrong = [], b = json(frozen.text), u = b?.unavailable
  if (frozen.status === 200) wrong.push(`the frozen call was not taken as lost: answered 200 after ${frozen.ms} ms (${frozen.text.slice(0, 100)})`)
  else {
    if (frozen.status !== 500) wrong.push(`answered ${frozen.status}, not 500`)
    if (u?.reason?._tag !== "Unconfirmed" || u?.ran !== true) wrong.push(`not Unavailable Unconfirmed, ran true: ${frozen.text.slice(0, 300)}`)
    if (!String(u?.reason?.detail).includes("mid-call bound")) wrong.push(`its detail does not name the mid-call bound: ${u?.reason?.detail}`)
  }
  if (frozen.ms >= FREEZE) wrong.push(`answered after ${frozen.ms} ms, once the freeze (${FREEZE} ms) was over`)
  const at = traced(frozen.headers)
  if (at === undefined) wrong.push("no call in the router's trace")
  else if (wrong.length > 0) wrong.push(`answered after ${frozen.ms} ms; its inbox: ${JSON.stringify(await held(at.inbox, at.call))}; the trace: ${frozen.headers["x-shem-trace"]?.slice(-1500)}`)
  else {
    const h = await held(at.inbox, at.call)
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
process.exit(failed ? 1 : 0)
