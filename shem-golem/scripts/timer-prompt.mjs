// A Shem timer ends when it is due, as on every other provider, not when Golem's scheduler next looks: Golem looks
// for due scheduled invocations every 2 s (read and measured on 1.6.1; this check passes on 1.6.4) (`worker_executor.scheduler.refresh_interval`), and a timer kept only as a
// scheduled `deliver` of a wake-up came a median 1.1 s and up to 4.1 s late (README, Timers). A waker (`Waker`) now
// sleeps until the timer is due and brings the wake-up; the scheduled one stays as a backstop.
// Here `CALLS` router requests, `CONCURRENCY` at a time, each to a new actor (`alarmrun.ring`, a 100 ms timer): for
// each, from its actor's oplog, the time from its timer's due time (which each wake-up carries) to the first wake-up in
// its queue. Each must be under `LATE_MAX`, and no wake-up may come before its due time (`timer-early`). With the scheduler alone a wake-up is late by
// where in the scheduler's 2 s round it falls: all 24 came 1,535 ms to 1,825 ms late (evidence/timer/).
// What it claims is a property of a server running nothing else (npm test runs it so, one check at a time; a parallel
// layout must run it alone on its server): that no wake-up waits for Golem's scheduler. It is not a bound under load.
// The time it measures is Golem running agents, never a wait of Shem's: the rest of the actor's turn after it takes
// the due time, the creation of its first waker (each of these 24 actors is new), and the waker's trigger back.
// Each stretches with the server. Sharing a server with nine other checks (2026-12-14, Golem 1.6.4), four wake-ups came
// 872 ms to 887 ms late, all four in one group of requests: for `run …66`, Golem's DEBUG log has the actor's
// `schedule_invocation` at 21.024, then almost nothing from the whole server for 450 ms (746 events in 21.0x, about
// ten until 21.53), the actor's call to its waker at 21.556, Golem's creation of that waker until 21.946, and the
// wake-up sent at 22.004 (the waker found its time already past): 883 ms, of which Shem's own code took none.
//   node scripts/timer-prompt.mjs <run> [<base URL>] [-- <golem args>...]
// Reads SHEM_GOLEM_API_URL and SHEM_GOLEM_API_TOKEN, as watch-held.mjs does.
import { need } from "./env.mjs"
import { execFileSync } from "node:child_process"
import { items } from "./oplog-items.mjs"

const dash = process.argv.indexOf("--")
const [run, base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`] = process.argv.slice(2, dash < 0 ? undefined : dash)
const golemArgs = dash < 0 ? ["-L"] : process.argv.slice(dash + 1)
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const CALLS = 24, CONCURRENCY = 4, MILLIS = 100, LATE_MAX = 500
const keys = Array.from({ length: CALLS }, (_, i) => `arg:{"run":${Number(run) * 100 + 50 + i}}`)
const answers = []
for (let i = 0; i < CALLS; i += CONCURRENCY)
  answers.push(...await Promise.all(keys.slice(i, i + CONCURRENCY).map(async (key) => {
    const t = Date.now()
    const r = await fetch(`${base}/alarmrun/${encodeURIComponent(key)}/ring`, { method: "POST", body: JSON.stringify({ millis: MILLIS }), signal: AbortSignal.timeout(60_000) })
      .then(async (r) => ({ status: r.status, text: await r.text() }), (e) => ({ status: 0, text: String(e) }))
    return { key, ...r, ms: Date.now() - t }
  })))
const got = execFileSync("golem", ["component", "get", ...golemArgs, "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
const component = JSON.parse(got.slice(got.indexOf("{"))).componentId
// (a string that is JSON, an enveloped call's body, decision 566, read into too)
const strings = (v, out = []) => { if (typeof v === "string") { out.push(v); if (/^[{[]/.test(v)) try { strings(JSON.parse(v), out) } catch {} } else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out); return out }
// (Golem leaves out an entry's body over a size, giving only its type and time: such an entry is kept with those)
const entryOf = (e) => e.entry ?? { type: e.entryType, timestamp: e.timestamp }
const oplog = async (name) => {
  const all = []
  for (let from = 1; ;) {
    const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(name)}/oplog?count=100&from=${from}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) })
    if (r.status !== 200) return undefined
    const j = await r.json()
    all.push(...items(j.entries).map(entryOf))
    if (!j.next || (j.entries ?? []).length === 0) return all
    from = j.next.nextOplogIndex
  }
}
const wrong = [], late = [], early = []
let tickCount = 0
for (const a of answers) {
  if (a.status !== 200 || !a.text.includes("rang")) { wrong.push(`${a.key}: ${a.status} ${a.text.slice(0, 160)}`); continue }
  const es = await oplog(`ShemAlarmrun(${JSON.stringify(a.key)})`)
  if (es === undefined) { wrong.push(`${a.key}: its oplog could not be read`); continue }
  // (each wake-up carries the due time its waker slept to, `at`: its lateness is its arrival in the actor's queue less
  // that, on the one clock of this machine's server. Until 2026-12-22 it was read from the actor's first
  // `schedule_invocation`, then its own scheduled wake-up, made just after it took the due time; since decision 671 the
  // actor first calls its waker and only then schedules the waker's backup wake-up, so that start fell tens of ms after
  // the due time: a wake-up on time read 10 to 27 ms under 0, and every lateness that much under its own)
  const ticks = es.flatMap((e) => {
    if (e.type !== "PendingAgentInvocation") return []
    const tick = strings(e.invocation ?? "").map((x) => { try { return JSON.parse(x) } catch { return undefined } }).find((x) => x?.t === "~tick")
    return typeof tick?.at === "number" ? [{ at: tick.at, ms: Date.parse(e.timestamp) - Math.ceil(tick.at) }] : []
  })
  if (ticks.length === 0) { wrong.push(`${a.key}: no wake-up carrying its due time in its queue`); continue }
  // (none may come before its time: the waker sleeps until it, src/shem-golem.ts's `wake`; an early one would fire
  // nothing, the actor's `~tick` firing only what is due, but it would mean the waker's sleep is gone)
  tickCount += ticks.length
  for (const t of ticks) if (t.ms < 0) early.push(`${a.key}: a wake-up came ${-t.ms} ms before its due time`)
  const ms = ticks[0].ms
  late.push(ms)
  if (ms >= LATE_MAX) wrong.push(`${a.key}: its wake-up came ${ms} ms late`)
}
const sorted = [...late].sort((x, y) => x - y)
const line = `${CALLS} requests with a ${MILLIS} ms timer, each answered (${Math.max(...answers.map((a) => a.ms))} ms at most); wake-up late ${sorted[0]} to ${sorted.at(-1)} ms (median ${sorted[sorted.length >> 1]}); bound ${LATE_MAX} ms, for a server running nothing else`
// (the bound holds on a server running nothing else: see the top)
const earliest = late.length === 0 ? "none read" : `the first of each ${sorted[0]} ms after its due time at the earliest`
if (early.length === 0) console.log(`ok - timer-early: none of the ${tickCount} wake-ups in the ${CALLS} actors' queues came before its due time (${earliest})`)
else console.log(`not ok - timer-early: ${early.length} of the ${tickCount} wake-ups came before their due time: ${early.slice(0, 6).join(", ")}`)
if (wrong.length === 0) console.log(`ok - timer-prompt: ${line}`)
else console.log(`not ok - timer-prompt: ${line}; ${wrong.length} wrong: ${wrong.slice(0, 6).join(", ")}`)
if (early.length > 0 || wrong.length > 0) process.exit(1)
