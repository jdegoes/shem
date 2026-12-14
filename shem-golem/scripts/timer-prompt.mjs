// A Shem timer ends when it is due, as on every other provider, not when Golem's scheduler next looks: Golem looks
// for due scheduled invocations every 2 s (read and measured on 1.6.1; this check passes on 1.6.4) (`worker_executor.scheduler.refresh_interval`), and a timer kept only as a
// scheduled `deliver` of a wake-up came a median 1.1 s and up to 4.1 s late (README, Timers). A waker (`Waker`) now
// sleeps until the timer is due and brings the wake-up; the scheduled one stays as a backstop.
// Here `CALLS` router requests, `CONCURRENCY` at a time, each to a new actor (`alarmrun.ring`, a 100 ms timer): for
// each, from its actor's oplog, the time from the `schedule_invocation` of its wake-up to the first wake-up in its
// queue, less the 100 ms asked for. Each must be under `LATE_MAX`. With the scheduler alone a wake-up is late by
// where in the scheduler's 2 s round it falls: all 24 came 1,535 ms to 1,825 ms late (evidence/timer/).
// What it claims is a property of a server running nothing else (npm test runs it so, one check at a time; a parallel
// layout must run it alone on its server): that no wake-up waits for Golem's scheduler. It is not a bound under load.
// The time it measures is Golem running agents, never a wait of Shem's: the rest of the actor's turn after its
// `schedule_invocation`, the creation of its first waker (each of these 24 actors is new), and the waker's trigger back.
// Each stretches with the server. Sharing a server with nine other checks (2026-12-14, Golem 1.6.4), four wake-ups came
// 872 ms to 887 ms late, all four in one group of requests: for `run …66`, Golem's DEBUG log has the actor's
// `schedule_invocation` at 21.024, then almost nothing from the whole server for 450 ms (746 events in 21.0x, about
// ten until 21.53), the actor's call to its waker at 21.556, Golem's creation of that waker until 21.946, and the
// wake-up sent at 22.004 (the waker found its time already past): 883 ms, of which Shem's own code took none.
//   node scripts/timer-prompt.mjs <run> [<base URL>] [-- <golem args>...]
// Reads SHEM_GOLEM_API_URL and SHEM_GOLEM_API_TOKEN, as watch-held.mjs does.
import { execFileSync } from "node:child_process"

const dash = process.argv.indexOf("--")
const [run, base = `${(process.env.SHEM_GOLEM_HTTP ?? "http://shem.localhost:9006").replace(/\/+$/, "")}/shem`] = process.argv.slice(2, dash < 0 ? undefined : dash)
const golemArgs = dash < 0 ? ["-L"] : process.argv.slice(dash + 1)
const api = (process.env.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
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
const strings = (v, out = []) => { if (typeof v === "string") out.push(v); else if (v && typeof v === "object") for (const x of Object.values(v)) strings(x, out); return out }
// (Golem leaves out an entry's body over a size, giving only its type and time: such an entry is kept with those)
const entryOf = (e) => e.entry ?? { type: e.entryType, timestamp: e.timestamp }
const oplog = async (name) => {
  const all = []
  for (let from = 1; ;) {
    const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(name)}/oplog?count=100&from=${from}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) })
    if (r.status !== 200) return undefined
    const j = await r.json()
    all.push(...(j.entries ?? []).map(entryOf))
    if (!j.next || (j.entries ?? []).length === 0) return all
    from = j.next.nextOplogIndex
  }
}
const wrong = [], late = []
for (const a of answers) {
  if (a.status !== 200 || !a.text.includes("rang")) { wrong.push(`${a.key}: ${a.status} ${a.text.slice(0, 160)}`); continue }
  const es = await oplog(`ShemAlarmrun(${JSON.stringify(a.key)})`)
  if (es === undefined) { wrong.push(`${a.key}: its oplog could not be read`); continue }
  const s = es.findIndex((e) => e.type === "Start" && e.functionName === "golem::rpc::wasm-rpc::schedule_invocation")
  const tick = s < 0 ? undefined : es.slice(s + 1).find((e) => e.type === "PendingAgentInvocation" && strings(e.invocation ?? "").join(" ").includes('"t":"~tick"'))
  if (tick === undefined) { wrong.push(`${a.key}: no wake-up after its schedule_invocation`); continue }
  // (from the `schedule_invocation`, which the actor makes after it has taken the timer's due time: a wake-up on time
  // can read a millisecond or two under 0, -1 ms in a busy run of 2026-12-14, not early)
  const ms = Date.parse(tick.timestamp) - Date.parse(es[s].timestamp) - MILLIS
  late.push(ms)
  if (ms >= LATE_MAX) wrong.push(`${a.key}: its wake-up came ${ms} ms late`)
}
const sorted = [...late].sort((x, y) => x - y)
const line = `${CALLS} requests with a ${MILLIS} ms timer, each answered (${Math.max(...answers.map((a) => a.ms))} ms at most); wake-up late ${sorted[0]} to ${sorted.at(-1)} ms (median ${sorted[sorted.length >> 1]}); bound ${LATE_MAX} ms, for a server running nothing else`
// (the bound holds on a server running nothing else: see the top)
if (wrong.length === 0) console.log(`ok - timer-prompt: ${line}`)
else { console.log(`not ok - timer-prompt: ${line}; ${wrong.length} wrong: ${wrong.slice(0, 6).join(", ")}`); process.exit(1) }
