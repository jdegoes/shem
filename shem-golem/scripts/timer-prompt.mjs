// A Shem timer ends when it is due, as on every other provider, not when Golem's scheduler next looks: Golem looks
// for due scheduled invocations every 2 s (read and measured on 1.6.1; this check passes on 1.6.4) (`worker_executor.scheduler.refresh_interval`), and a timer kept only as a
// scheduled `deliver` of a wake-up came a median 1.1 s and up to 4.1 s late (README, Timers). A waker (`Waker`) now
// sleeps until the timer is due and brings the wake-up; the scheduled one stays as a backstop.
// Here `CALLS` router requests, `CONCURRENCY` at a time, each to a new actor (`alarmrun.ring`, a 100 ms timer): for
// each, from its actor's oplog, the time from the `schedule_invocation` of its wake-up to the first wake-up in its
// queue, less the 100 ms asked for. Each must be under `LATE_MAX`. With the scheduler alone a wake-up is late by
// where in the scheduler's 2 s round it falls: all 24 came 1,535 ms to 1,825 ms late (evidence/timer/).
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
  const ms = Date.parse(tick.timestamp) - Date.parse(es[s].timestamp) - MILLIS
  late.push(ms)
  if (ms >= LATE_MAX) wrong.push(`${a.key}: its wake-up came ${ms} ms late`)
}
const sorted = [...late].sort((x, y) => x - y)
const line = `${CALLS} requests with a ${MILLIS} ms timer, each answered (${Math.max(...answers.map((a) => a.ms))} ms at most); wake-up late ${sorted[0]} to ${sorted.at(-1)} ms (median ${sorted[sorted.length >> 1]})`
if (wrong.length === 0) console.log(`ok - timer-prompt: ${line}`)
else { console.log(`not ok - timer-prompt: ${line}; ${wrong.length} wrong: ${wrong.slice(0, 6).join(", ")}`); process.exit(1) }
