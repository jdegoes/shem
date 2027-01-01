// Ticket 146's beat-replay check (the coordinator, 2026-12-28): the run's end wakes its beater by ending the beat's
// timer itself, which Golem records as one `Cancelled` (its record of a dropped call); G69 is a replay bug on that same
// record (decision 697), so a worker whose oplog holds the beater's `Cancelled` is interrupted or crashed, and replayed,
// at four points, each through `actvia.via` (src/app.ts) calling `fnsleep` for MILLIS, over one beat:
// - BR-1 `after-cancel`: the run's end held just after the beater's timer is ended (`x-shem-test-beat-hold`, traced
//   only, `BEAT_HOLD`): interrupted there, the `Cancelled` in the invocation it replays;
// - BR-2 `after-join`: held just after the beater is joined, before the invocation ends: interrupted there;
// - BR-3 `later`: a call run to its end (its `Cancelled` before the invocation's end), then a later invocation of the
//   same worker (a router's `fnsleep`, its handle chosen to land there) interrupted while it runs: Golem drops an idle
//   worker's interrupt and its simulated crash (G08; br12, br13), so the worker is interrupted busy. A pooled worker
//   snapshots at every invocation's end (decision 698), so its resume restores that snapshot and replays only the later
//   invocation: a server log "Replay state" record after the interrupt must skip a region covering the earlier
//   Cancelled (br15). The one path that would replay an earlier Cancelled, a resume that cannot use its snapshot and
//   falls back to a full replay (Golem 1.6.5 does so on a diverged snapshot: G28, read at v1.6.4; G48, seen on 1.6.5),
//   is not tested: forcing it takes a guest whose replay diverges;
// - BR-4 `after-cancel` crash: held as BR-1, then Golem's simulated crash (`interrupt?recovery-immediately=true`), which
//   leaves no entry on the agent: its replay proven by the server log's "Replay state" records after it
//   (SHEM_GOLEM_SERVER_LOG, as await-dropped.mjs reads them).
// Each: the interrupt landed (an `Interrupted` entry after the point; BR-4, a replay), the worker resumed, its call
// answered within HANG_GUARD (BR-3: the later call), and the worker's next invocation answered too: its `timedLook`,
// invoked on that worker (routed calls landed elsewhere, bc10). A hang is a failure. Prints `ok - BR-n ...` or
// `not ok - BR-n ...`; exits 1 on any failure.
//   node scripts/beat-replay.mjs [run]   (in scripts/golem-server.mjs --deploy)
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs"
import { answerOf, envelope } from "./envelope.mjs"
import { need } from "./env.mjs"
import { slotOf } from "./pool-slots.mjs"
import { items } from "./oplog-items.mjs"
import { bound } from "./src-bounds.mjs"
import { agentGone } from "../src/oplog-page.ts"

const run = process.argv[2] ?? String(Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const BEAT = bound("WORKER_BEAT"), HOLD = bound("BEAT_HOLD")
/** A call over one beat at least, so its run has a beat timer to end. */
const MILLIS = 2 * BEAT
/** A replayed call's answer: the worker's restart (`FIRST_START`), the hold, the call's own run, and the slot's bound. */
const HANG_GUARD = bound("FIRST_START") + HOLD + MILLIS + bound("MID_CALL_BOUND")
const out = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8" })
const component = JSON.parse(out.slice(out.indexOf("{"))).componentId
const workerPath = (agent) => `${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = false
const report = (name, wrong) => { if (wrong.length === 0) console.log(`ok - ${name}`); else { failed = true; console.log(`not ok - ${name}: ${wrong.join("; ")}`) } }

const oplog = async (agent) => {
  const all = []
  for (let from = 1; ;) {
    const r = await fetch(`${workerPath(agent)}/oplog?from=${from}&count=200`, { headers: auth, signal: AbortSignal.timeout(60_000) })
    const text = await r.text()
    if (agentGone(r.status, text)) return []
    if (r.status !== 200) throw new Error(`${agent}'s oplog from ${from}: HTTP ${r.status} ${text.slice(0, 200)}`)
    const j = JSON.parse(text), page = items(j.entries)
    all.push(...page)
    if (!j.next || page.length === 0) return all
    from = j.next.nextOplogIndex
  }
}
const typeOf = (e) => String(e.entry.type)
const fnOf = (e) => e.entry.functionName ?? ""
/** `actvia.via` of `fnsleep` for `ms`, its run tagged `tag` (the hold's marker, if any, inside it). */
const via = (tag, ms) => {
  const t = Date.now()
  const key = encodeURIComponent(`arg:${JSON.stringify({ run: tag })}`)
  return fetch(`${base}/actvia/${key}/via`, { method: "POST", body: JSON.stringify({ fn: "sleep", ms, run: tag }), headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(HANG_GUARD) })
    .then(async (r) => ({ status: r.status, text: await r.text(), ms: Date.now() - t }), (e) => ({ status: 0, text: `no answer within ${HANG_GUARD} ms: ${e?.name ?? ""} ${e?.message ?? e}`, ms: Date.now() - t }))
}
/** Whether an answer is a 503 NotStarted whose call never ran (`ran: false`), as every router answers it (decision
 *  635), deletion-replay.mjs's `notStartedUnrun`. */
const notStartedUnrun = (a) => {
  if (a.status !== 503) return false
  try { const b = JSON.parse(a.text); return b?.unavailable?.ran === false && b?.unavailable?.reason?._tag === "NotStarted" } catch { return false }
}
/** `via(tag)` sent, and the worker its run started in, from its TriggerLog; or why not. The call is heard as well as
 *  its worker looked for (ticket 485): one answered before its worker is named fails at once, naming its answer,
 *  rather than waiting out HANG_GUARD for a worker that never comes. A 503 NotStarted with `ran: false` (its actor not
 *  made within the sender's `CREATE_VISIBLE` under load: nothing of it ran) is "not yet", and the call is sent again,
 *  within HANG_GUARD of the first, as deletion-replay's DR-10 does. */
const started = async (tag) => {
  for (const by = Date.now() + HANG_GUARD; ;) {
    let answer
    const call = via(tag, MILLIS).then((a) => { answer = a; return a })
    const found = await until(HANG_GUARD, async () => workerOf(tag) ?? (answer !== undefined ? { answered: true } : undefined))
    if (typeof found === "string") return { call, worker: found }
    if (found === undefined) return { why: `${tag}'s worker never named in its TriggerLog within ${HANG_GUARD} ms, its call unanswered` }
    const late = workerOf(tag)
    if (late !== undefined) return { call, worker: late }
    if (notStartedUnrun(answer) && Date.now() < by) {
      console.log(`# beat-replay: ${tag}: not started (503 NotStarted, ran false, after ${answer.ms} ms): sent again`)
      await sleep(1_000)
      continue
    }
    return { why: `${tag} answered ${answer.status} after ${answer.ms} ms before its worker was named in its TriggerLog: ${answer.text.slice(0, 200)}` }
  }
}
const said = (a) => { try { return String(JSON.parse(a.text)) } catch { return a.text } }
const answeredOk = (a, ms) => a.status === 200 && said(a).startsWith(`ok ${ms}`)
/** The worker `fnsleep`'s run under `tag` reported it started in (its agent's name), or undefined. */
const workerOf = (tag) => {
  try {
    const logged = execFileSync("golem", ["agent", "invoke", "-L", "--format", "json", `TriggerLog(${JSON.stringify(tag)})`, "list"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
    const line = logged.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
    if (line === undefined) return undefined
    const a = JSON.parse(JSON.parse(line).resultJson.value.value).map((e) => typeof e === "string" ? JSON.parse(e) : e).find((e) => e.started)?.agent
    return typeof a === "string" ? a.slice(a.indexOf("/") + 1) : undefined
  } catch { return undefined }
}
const until = async (ms, f) => { const end = Date.now() + ms; for (;;) { const v = await f(); if (v) return v; if (Date.now() > end) return undefined; await sleep(250) } }
const post = (agent, what) => fetch(`${workerPath(agent)}/${what}`, { method: "POST", headers: auth, signal: AbortSignal.timeout(10_000) }).then((r) => r.status, () => 0)
/** The index of the entry after which `point` holds in `log` (its run's end held there), or undefined. */
const pointIn = (log, from, point) => {
  const later = log.filter((e) => e.oplogIndex > from)
  const c = later.find((e) => typeOf(e) === "Cancelled")
  if (point === "later") return undefined
  if (c === undefined) return undefined
  const hold = later.find((e) => e.oplogIndex > c.oplogIndex && typeOf(e) === "Start" && /monotonic-clock::wait-for/.test(fnOf(e)))
  return hold?.oplogIndex
}
/** Golem's replays of `agent` from `since` on, as its server log (SHEM_GOLEM_SERVER_LOG, the last 64 MB) records them:
 *  each "Replay state" record naming the agent, its `last_replayed_index` (as await-dropped.mjs reads them); undefined if
 *  the log is not read. A simulated crash leaves no entry on the agent, so its replay is proven here. */
const replaysOf = (agent, since) => replayRecordsOf(agent, since)?.map((r) => r.index)
/** As replaysOf, each record with the oplog regions its replay skips (`skipped_regions`: a snapshot's restore skips
 *  the history it holds, decision 698's per-invocation snapshot), `[start, end]` each. */
const replayRecordsOf = (agent, since) => {
  const path = process.env.SHEM_GOLEM_SERVER_LOG
  if (path === undefined || !existsSync(path)) return undefined
  const size = statSync(path).size, n = Math.min(size, 64 * 1024 * 1024), fd = openSync(path, "r"), buf = Buffer.alloc(n)
  readSync(fd, buf, 0, n, size - n)
  closeSync(fd)
  const inner = /\("([^"]+)"\)/.exec(agent)?.[1] ?? agent
  const replays = []
  let record = []
  const take = () => {
    const text = record.join("\n")
    record = []
    if (!text.includes(inner) || !text.includes("Replay state")) return
    const t = Date.parse(/(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z)/.exec(text)?.[1] ?? "")
    const i = /last_replayed_index: AtomicOplogIndex\((\d+)\)/.exec(text)?.[1]
    const regions = /skipped_regions: DeletedRegions \{ regions: (.*?) \}, next_skipped_region/.exec(text)?.[1] ?? ""
    const skipped = [...regions.matchAll(/OplogRegion \{ start: OplogIndex\((\d+)\), end: OplogIndex\((\d+)\) \}/g)].map((m) => [Number(m[1]), Number(m[2])])
    if (t >= since - 50 && i !== undefined) replays.push({ index: Number(i), skipped })
  }
  for (const line of buf.toString("utf8").replace(/\x1b\[[0-9;]*m/g, "").split("\n")) {
    if (/^\s*\d{4}-\d\d-\d\dT/.test(line)) take()
    record.push(line)
  }
  take()
  return replays
}
/** Crash `agent` (Golem's simulated crash, `recovery-immediately`) once `ready(log)` names an index, and see Golem
 *  replay it past that index. */
const crashAt = async (agent, ready) => {
  const at = await until(HANG_GUARD, async () => ready(await oplog(agent)))
  if (at === undefined) return `the point never came in ${agent}'s oplog within ${HANG_GUARD} ms`
  const t = Date.now()
  const s = await post(agent, "interrupt?recovery-immediately=true")
  if (s !== 200) return `the simulated crash of ${agent} answered ${s}`
  // (a replay after the crash, at any index: a "Replay state" record names the index replayed so far when it is
  // written; bc10's, after a crash at #361, named 169 and 322, so "past the point" is not what one says)
  const replayed = await until(HANG_GUARD, async () => { const r = replaysOf(agent, t); return r === undefined ? "no-log" : r.length > 0 ? "replayed" : false })
  if (replayed === "no-log") return "the server log (SHEM_GOLEM_SERVER_LOG) is not read: the crash's replay cannot be proven"
  if (!replayed) return `no replay of ${agent} in the server log within ${HANG_GUARD} ms of its simulated crash at #${at}`
  console.log(`# beat-replay: ${agent} crashed at #${at}; its replays after it, as the server log records them: ${JSON.stringify(replaysOf(agent, t))}`)
  return undefined
}
/** Interrupt `agent` once `ready(log)` names an index, see the interrupt land after it, and resume it. */
const interruptAt = async (agent, ready) => {
  const at = await until(HANG_GUARD, async () => ready(await oplog(agent)))
  if (at === undefined) return `the point never came in ${agent}'s oplog within ${HANG_GUARD} ms`
  const s = await post(agent, "interrupt")
  if (s !== 200) return `the interrupt of ${agent} answered ${s}`
  const landed = await until(10_000, async () => (await oplog(agent)).some((e) => e.oplogIndex > at && typeOf(e) === "Interrupted"))
  const r = await post(agent, "resume")
  if (!landed) return `no Interrupted entry after #${at} in ${agent}'s oplog (resume answered ${r})`
  if (r !== 200) return `the resume of ${agent} answered ${r}`
  return undefined
}
/** The worker's next invocation answered: its `timedLook` (a read of the worker's own state), called on that very
 *  worker, within HANG_GUARD. (Calls routed through the pool landed elsewhere: in bc10, none of 12 ran on the worker.) */
const nextOn = (worker) => {
  const t = Date.now()
  try {
    const o = execFileSync("golem", ["agent", "invoke", "-L", "--format", "json", worker, "timedLook", ...envelope({})], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: HANG_GUARD })
    const line = o.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
    if (line === undefined) return `${worker}'s next invocation (timedLook) gave no result: ${o.slice(0, 200)}`
    JSON.parse(answerOf(JSON.parse(line).resultJson.value))
    return undefined
  } catch (e) {
    return `${worker}'s next invocation (timedLook) failed after ${Date.now() - t} ms: ${String(e?.stderr ?? e?.message ?? e).slice(0, 200)}`
  }
}
/** A first call run to its end on its worker, its `Cancelled` there: the worker. */
const settledWorker = async (tag) => {
  // (a 503 NotStarted with `ran: false` sent again, as `started` does)
  let a = await via(tag, MILLIS)
  for (const by = Date.now() + HANG_GUARD; notStartedUnrun(a) && Date.now() < by; a = await via(tag, MILLIS)) {
    console.log(`# beat-replay: ${tag}: not started (503 NotStarted, ran false, after ${a.ms} ms): sent again`)
    await sleep(1_000)
  }
  const w = workerOf(tag)
  if (!answeredOk(a, MILLIS)) return { why: `${tag} answered ${a.status} after ${a.ms} ms: ${said(a).slice(0, 200)}` }
  if (w === undefined) return { why: `${tag}'s worker not named in its TriggerLog` }
  return { worker: w }
}

for (const [n, point, crash] of [[1, "after-cancel", false], [2, "after-join", false], [4, "after-cancel", true]]) {
  const wrong = [], tag = `br${n}-${run} x-shem-test-beat-hold: ${point};`
  const s = await started(tag)
  if (s.why !== undefined) { report(`BR-${n} ${point}`, [s.why]); continue }
  const { call, worker } = s
  const from = Math.max(0, ...(await oplog(worker)).filter((e) => typeOf(e) === "AgentInvocationStarted").map((e) => e.oplogIndex))
  const why = await (crash ? crashAt : interruptAt)(worker, (log) => pointIn(log, from, point))
  if (why !== undefined) wrong.push(why)
  const a = await call
  if (!answeredOk(a, MILLIS)) wrong.push(`the call answered ${a.status} after ${a.ms} ms: ${said(a).slice(0, 200)}`)
  const next = nextOn(worker)
  if (next !== undefined) wrong.push(next)
  const log = await oplog(worker)
  report(`BR-${n} ${point}${crash ? " crash" : ""}: a worker ${crash ? "crashed (Golem's simulated crash)" : "interrupted"} ${point === "after-cancel" ? "just after its beater's timer is ended" : "after its beater is joined, before the invocation ends"} replays, answers its call and its next (${worker}, ${log.filter((e) => typeOf(e) === "Cancelled").length} Cancelled in its oplog)`, wrong)
}
{
  const wrong = [], first = await settledWorker(`br3-${run}-a`)
  if (first.why !== undefined) wrong.push(first.why)
  else {
    const worker = first.worker
    const cancelled = (await oplog(worker)).filter((e) => typeOf(e) === "Cancelled").length
    if (cancelled === 0) wrong.push(`${worker}'s oplog holds no Cancelled after its first call`)
    // (its run ended, the worker idle: Golem drops an idle worker's interrupt, and its simulated crash too (G08's
    // "which is idle"; br12, br13: no `Interrupted`, no replay), so a later invocation is made to run on that worker
    // and is interrupted while it runs: a router's call of `fnsleep` whose handle (`x-shem-test-handle`) hashes to the
    // worker's claim agent, whose lowest free slot is the worker's, nothing else being in flight (`claimWorker`). Its
    // replay goes through the earlier invocation's Cancelled; the call must answer, and the worker's next invocation)
    // (the worker's claim agent by slotOf, which reads a retired slot's name too, `w-3-<j>-<i>-r<r>`: f146p's BR-3 ran
    // on `w-3-3-0-r1` and this file's own pattern, without the retirement, called it no pooled worker)
    let slot
    try { slot = slotOf(worker) } catch { slot = undefined }
    const key = slot === undefined ? undefined : (() => { for (let i = 0; ; i++) if (parseInt(createHash("sha256").update(`http-br3-${run}-${i}`).digest("hex").slice(0, 8), 16) % 8 === slot.j) return `br3-${run}-${i}` })()
    if (key === undefined) wrong.push(`HARNESS: ${worker} is not a pooled worker's name`)
    else {
      const tag = `br3-${run}-b`, t = Date.now()
      const later = fetch(`${base}/fn/fnsleep`, { method: "POST", body: JSON.stringify({ run: tag, millis: MILLIS, step: 0 }), headers: { "content-type": "application/json", "x-shem-test-handle": key }, signal: AbortSignal.timeout(HANG_GUARD) })
        .then(async (r) => ({ status: r.status, text: await r.text(), ms: Date.now() - t }), (e) => ({ status: 0, text: `no answer within ${HANG_GUARD} ms: ${e?.name ?? ""} ${e?.message ?? e}`, ms: Date.now() - t }))
      const on = await until(HANG_GUARD, async () => workerOf(tag))
      if (on !== worker) wrong.push(`HARNESS: the later call ran on ${on ?? "no worker"}, not ${worker}`)
      else {
        const log = await oplog(worker)
        const from = Math.max(0, ...log.filter((e) => typeOf(e) === "AgentInvocationStarted").map((e) => e.oplogIndex))
        const cancelledAt = log.filter((e) => e.oplogIndex < from && typeOf(e) === "Cancelled").at(-1)?.oplogIndex
        if (cancelledAt === undefined) wrong.push(`${worker}'s oplog holds no Cancelled before its later invocation (#${from})`)
        const ti = Date.now()
        const why = await interruptAt(worker, (l) => l.find((e) => e.oplogIndex > from + 2)?.oplogIndex)
        if (why !== undefined) wrong.push(why)
        // (the replay restored the worker's snapshot, its skipped region covering the earlier Cancelled: a pooled
        // worker snapshots at every invocation's end (decision 698), so a resume replays only its current invocation and
        // never an earlier Cancelled (br15: anchor #501, region 2 to 499, the Cancelled at #483); the coordinator's
        // ruling (a), 2026-12-29. A "Replay state" record after the interrupt says so)
        else if (cancelledAt !== undefined) {
          const covers = (r) => r.skipped.some(([s, e]) => s <= cancelledAt && cancelledAt <= e)
          const seen = await until(HANG_GUARD, async () => { const r = replayRecordsOf(worker, ti); return r === undefined ? "no-log" : r.some(covers) ? "covered" : false })
          const records = JSON.stringify(replayRecordsOf(worker, ti))
          if (seen === "no-log") wrong.push("the server log (SHEM_GOLEM_SERVER_LOG) is not read: the replay cannot be proven")
          else if (!seen) wrong.push(`no replay of ${worker} in the server log after its interrupt whose skipped region covers its earlier Cancelled (#${cancelledAt}): ${records}`)
          else console.log(`# beat-replay: ${worker} interrupted in a later invocation (#${from}); its replays after it (index, skipped regions), as the server log records them: ${records}, the earlier Cancelled at #${cancelledAt} skipped (its snapshot restored)`)
        }
      }
      const a = await later
      if (a.status !== 200 || String(a.text).trim() !== String(MILLIS)) wrong.push(`the later call answered ${a.status} after ${a.ms} ms: ${String(a.text).slice(0, 200)}`)
      const next = nextOn(worker)
      if (next !== undefined) wrong.push(next)
    }
  }
  report(`BR-3 later: a worker whose earlier invocation holds its beater's Cancelled, interrupted in a later invocation, restores its snapshot past it, replays and answers it and its next (${first.worker ?? "no worker"})`, wrong)
}
process.exit(failed ? 1 : 0)
