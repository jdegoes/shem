// A caller still there is not taken for gone when Golem holds its pool inbox (README, Pool): Golem held one pool inbox
// 16.1 s on a snapshot's status checkpoint, with every invocation of its slot queued behind. Here six router calls to
// existing actors (`alarmrun.ring`, 40 s each, each actor made by a first call) are under way, polling their pool
// inboxes; four times, a reaper's `hold` (traced only) holds each of the 16 pool inboxes 5 s and runs its watch at once,
// as `poolWatch` does: the watch's sweep is queued just behind the hold, and, for a caller that was between two polls
// when the hold began (a poll every `POLL_MAX`, 250 ms), before that caller's next poll. Judged when it runs,
// such a caller had not polled for 5 s and was taken for gone: its invocation was interrupted and its router's agent
// deleted. Judged as of when it was asked for, each call is answered. The case is made only if, in some call's pool
// inbox, a sweep was queued after a hold began and before that call's next poll (read from the inbox's oplog).
//   node scripts/watch-held.mjs <run> [<base URL>] [-- <golem args>...]
// Reads SHEM_GOLEM_API_URL and SHEM_GOLEM_API_TOKEN, as helpers-gone.mjs does.
import { execFile, execFileSync } from "node:child_process"

const dash = process.argv.indexOf("--")
const [run, base = `${(process.env.SHEM_GOLEM_HTTP ?? "http://shem.localhost:9006").replace(/\/+$/, "")}/shem`] = process.argv.slice(2, dash < 0 ? undefined : dash)
const golemArgs = dash < 0 ? ["-L"] : process.argv.slice(dash + 1)
const api = (process.env.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const HOLD = 5000, WAIT = 40_000, CALLS = 6, CYCLES = 4
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const keys = Array.from({ length: CALLS }, (_, i) => `arg:{"run":${Number(run) * 10 + i}}`)
const ring = (key, millis) => fetch(`${base}/alarmrun/${encodeURIComponent(key)}/ring`, { method: "POST", body: JSON.stringify({ millis }), signal: AbortSignal.timeout(90_000) })
for (const key of keys) await (await ring(key, 1)).text()
const t0 = Date.now()
const calls = keys.map((key) => ring(key, WAIT).then(async (r) => ({ key, status: r.status, text: await r.text(), slot: /in (pool-\d+-\d+)\)/.exec(r.headers.get("x-shem-trace") ?? "")?.[1], ms: Date.now() - t0 }),
  (e) => ({ key, status: 0, text: String(e), ms: Date.now() - t0 })))
const notHeld = []
for (let cycle = 0; cycle < CYCLES; cycle++) {
  // (the first once the calls are polling: the routers are made and the actor's invocations sent within 2 s)
  await sleep(cycle === 0 ? 2500 : HOLD + 1500)
  const slots = JSON.stringify(Array.from({ length: 16 }, (_, n) => `pool-2-${n}`))
  const held = await new Promise((resolve) =>
    // (without the CLI's live stream, and bounded: Golem 1.6.1 once never answered a hold's trigger, and the CLI's
    // stream, reconnecting every 10 ms to an agent it could not find, sent 366,348 requests in 15 minutes, until the
    // server was stopped: README, Test)
    execFile("golem", ["agent", "invoke", ...golemArgs, "--no-stream", "--trigger", "ShemReaper()", "hold", slots, String(HOLD)], { encoding: "utf8", timeout: 60_000, killSignal: "SIGKILL" },
      (e, out, err) => resolve(e ? `${e.killed ? "no answer in 60 s: " : ""}${String(err || e).slice(0, 300)}` : undefined)))
  if (held !== undefined) notHeld.push(held)
}
const answers = await Promise.all(calls)
const wrong = answers.filter((a) => a.status !== 200 || !a.text.includes("rang"))
  .map((a) => `${a.key}${a.slot ? ` (${a.slot})` : ""}: ${a.status} ${a.text.slice(0, 160)} after ${a.ms} ms`)
if (notHeld.length > 0) wrong.push(`not held: ${notHeld.join("; ")}`)
// (the case is made only if some sweep was queued before a caller's next poll: its call was under way, polling)
const got = execFileSync("golem", ["component", "get", ...golemArgs, "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
const component = JSON.parse(got.slice(got.indexOf("{"))).componentId
// (its entries since t0, read back from its last page; Golem leaves out an entry's body over a size, giving only its
// type and time: such an entry is kept with those)
const oplog = async (name) => {
  const path = `${api}/v1/components/${component}/workers/${encodeURIComponent(name)}`, headers = { authorization: `Bearer ${token}` }
  const last = Number((await (await fetch(path, { headers })).json()).lastOplogIndex ?? 0)
  const all = []
  for (let from = Math.max(1, last - 99); ; from = Math.max(1, from - 100)) {
    const j = await (await fetch(`${path}/oplog?count=100&from=${from}`, { headers })).json()
    const es = (j.entries ?? []).map((e) => e.entry ? e : { ...e, entry: { type: e.entryType, timestamp: e.timestamp } })
    all.unshift(...es.filter((e) => !all.some((x) => x.oplogIndex === e.oplogIndex)))
    if (from === 1 || es.length === 0 || Date.parse(es[0].entry.timestamp) < t0) return all
  }
}
const strings = (v) => v === null || typeof v !== "object" ? (typeof v === "string" ? [v] : []) : Object.values(v).flatMap(strings)
const invoked = (type, m) => (e) => e.entry.type === type && e.entry.invocation?.methodName === m
let made = 0
for (const a of answers.filter((x) => x.slot !== undefined)) {
  const es = (await oplog(`ShemInbox("${a.slot}")`)).filter((e) => Date.parse(e.entry.timestamp) >= t0)
  for (const h of es.filter(invoked("PendingAgentInvocation", "hold"))) {
    const after = es.filter((e) => e.oplogIndex > h.oplogIndex)
    const sweep = after.find(invoked("PendingAgentInvocation", "sweep"))
    const poll = after.find((e) => invoked("PendingAgentInvocation", "pollCall")(e) && strings(e.entry.invocation.functionInput).includes(a.key))
    if (sweep !== undefined && poll !== undefined && sweep.oplogIndex < poll.oplogIndex) made++
  }
}
if (made === 0 && wrong.length === 0) wrong.push("the case was not made: in no call's pool inbox was a sweep queued after a hold and before that call's next poll")
console.log(wrong.length === 0
  ? `ok - watch-held-slot: ${CALLS} calls under way while their pool inboxes were held ${HOLD} ms ${CYCLES} times, each answered (${answers.map((a) => `${a.ms} ms`).join(", ")}); ${made} times a sweep was queued before a caller's next poll`
  : `not ok - watch-held-slot: ${wrong.join("; ")}`)
process.exit(wrong.length === 0 ? 0 : 1)
