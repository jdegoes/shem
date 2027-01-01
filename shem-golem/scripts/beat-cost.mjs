// What a worker's beat costs (ticket 146, decision 776's bound for an actor's call of a function): a router's call of
// `actvia.via`, whose actor calls `fnsleep` for MILLIS in one sleep, its worker beating its claim slot every
// `WORKER_BEAT`; then, from the REST oplogs, each beat's entries and their size: the claim agent's (each `wBeat`
// invocation's pending entry, if any, and every entry from its start to its completion) and the worker's (every entry
// its run wrote from the first that names wBeat to the last, over the beats between them: the beat's host call and
// its timer's steps). Sizes are of the entries as the REST API serves them, as JSON: Golem stores them more compactly,
// so these are an upper bound. Then the cost of one day of an open call: 86 400 000 / WORKER_BEAT beats. A
// measurement: it exits 0 with the figures, 1 if a call or an oplog could not be read. Then a router's call of `fnvia`
// over `fnsleep`, each of its two workers' whole invocation per beat interval (the run's other loops).
//   node scripts/beat-cost.mjs [run]   (in scripts/golem-server.mjs --deploy)
import { execFileSync } from "node:child_process"
import { need } from "./env.mjs"
import { items, methodOf } from "./oplog-items.mjs"
import { bound } from "./src-bounds.mjs"
import { agentGone } from "../src/oplog-page.ts"

const run = process.argv[2] ?? String(Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const BEAT = bound("WORKER_BEAT")
const MILLIS = 60_000
const fail = (why) => { console.log(`not ok - beat-cost: ${why}`); process.exit(1) }
const out = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8" })
const component = JSON.parse(out.slice(out.indexOf("{"))).componentId
/** An agent's oplog, every item read through `items`, or undefined if the agent was never made: Golem answers an
 *  agent that is not there 400 "does not exist", not 404, read through `agentGone` (runs bc2 and bc3: only the claim
 *  agents the pool has used are made, and `wpool-3-0` was not). */
const oplog = async (agent) => {
  const all = []
  for (let from = 1; ;) {
    const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}/oplog?from=${from}&count=200`, { headers: auth, signal: AbortSignal.timeout(60_000) })
    const text = await r.text()
    if (agentGone(r.status, text)) return undefined
    if (r.status !== 200) fail(`${agent}'s oplog from ${from}: HTTP ${r.status} ${text.slice(0, 200)}`)
    const j = JSON.parse(text)
    const page = items(j.entries)
    all.push(...page)
    if (!j.next || page.length === 0) return all
    from = j.next.nextOplogIndex
  }
}
const t = Date.now()
const key = encodeURIComponent(`arg:${JSON.stringify({ run: `bc-${run}` })}`)
const r = await fetch(`${base}/actvia/${key}/via`, { method: "POST", body: JSON.stringify({ fn: "sleep", ms: MILLIS, run: `bc-${run}` }), headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(MILLIS + 300_000) })
const text = await r.text()
let said
try { said = String(JSON.parse(text)) } catch { said = text }
if (r.status !== 200 || !said.startsWith(`ok ${MILLIS}`)) fail(`the call answered ${r.status} after ${Date.now() - t} ms: ${text.slice(0, 300)}`)
const size = (e) => JSON.stringify(e).length
const typeOf = (e) => String(e.entry.type)
// (the claim agents, wpool-3-0 to wpool-3-7: the call's is the one whose oplog has its beats)
// (a figure is never vacuous: the agents read and those skipped as gone are counted and said, and the measure fails by
// name unless a claim agent's oplog and the worker's were read and each counts a wBeat)
let claim
const readAgents = [], goneAgents = []
for (let k = 0; k < 8 && claim === undefined; k++) {
  const name = `ShemInbox("wpool-3-${k}")`, log = await oplog(name)
  ;(log === undefined ? goneAgents : readAgents).push(name)
  if (log?.some((e) => methodOf(e) === "wBeat")) claim = { name, log }
}
const counted = () => `${readAgents.length} agents read (${readAgents.join(", ")}), ${goneAgents.length} skipped as gone (${goneAgents.join(", ")})`
if (readAgents.length === 0) fail(`no claim agent's oplog was read: ${counted()}`)
if (claim === undefined) fail(`no claim agent's oplog has a wBeat: ${counted()}`)
let beats = 0, claimEntries = 0, claimBytes = 0
const claimSpans = []
for (let i = 0; i < claim.log.length; i++) {
  if (methodOf(claim.log[i]) !== "wBeat") continue
  if (!/Started/.test(typeOf(claim.log[i]))) { claimEntries++; claimBytes += size(claim.log[i]); claimSpans.push(claim.log[i]); continue }
  beats++
  for (let j = i; j < claim.log.length; j++) {
    claimEntries++
    claimBytes += size(claim.log[j])
    claimSpans.push(claim.log[j])
    if (/Finished|Completed/.test(typeOf(claim.log[j]))) { i = j; break }
  }
}
if (beats < 2) fail(`${claim.name} has ${beats} beats`)
// (the worker, named by fnsleep's own start in its TriggerLog)
const logged = execFileSync("golem", ["agent", "invoke", "-L", "--format", "json", `TriggerLog("bc-${run}")`, "list"], { encoding: "utf8" })
const line = logged.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
if (line === undefined) fail(`no TriggerLog answer: ${logged.slice(0, 300)}`)
const started = JSON.parse(JSON.parse(line).resultJson.value.value).map((e) => typeof e === "string" ? JSON.parse(e) : e).find((e) => e.started)
const workerName = typeof started?.agent === "string" ? started.agent.slice(started.agent.indexOf("/") + 1) : undefined
if (workerName === undefined) fail("fnsleep's start named no worker")
const wlog = await oplog(workerName)
;(wlog === undefined ? goneAgents : readAgents).push(workerName)
if (wlog === undefined) fail(`the worker ${workerName}'s oplog was not read, the agent gone: ${counted()}`)
const at = wlog.map((e, i) => (JSON.stringify(e).includes("wBeat") ? i : -1)).filter((i) => i >= 0)
if (at.length < 2) fail(`${workerName}'s oplog names wBeat ${at.length} times: ${counted()}`)
// (beats counted in the claim agent, which runs each one the worker sends: the worker's oplog names wBeat in more than
// one entry per beat, 35 for 11 beats in run bc4, whose figure divided by the entries and so was a third of a beat's;
// its span, from the first beat's first entry naming wBeat to the last beat's, is beats - 1 periods)
if (at.length < beats) fail(`${workerName}'s oplog names wBeat ${at.length} times, under the claim agent's ${beats} beats: ${counted()}`)
const kinds = {}
for (const i of at) { const e = wlog[i].entry, k = `${e.type}${e.functionName ? ` ${e.functionName}` : ""}`; kinds[k] = (kinds[k] ?? 0) + 1 }
console.log(`# beat-cost: the worker's entries naming wBeat: ${Object.entries(kinds).map(([k, n]) => `${n} ${k}`).join(", ")}`)
const span = wlog.slice(at[0], at.at(-1)), gaps = beats - 1
const wEntries = span.length / gaps, wBytes = span.reduce((a, e) => a + size(e), 0) / gaps
const cEntries = claimEntries / beats, cBytes = claimBytes / beats
const perDay = Math.round(86_400_000 / BEAT)
const mb = (b) => (b / 1024 / 1024).toFixed(1)
// (what one beat writes, by kind: an entry's type, its host function or method; per beat, by count and served size,
// largest first; and one period's entries in order, from the first entry naming wBeat, runs of a kind counted)
const kindOf = (e) => `${e.entry.type}${e.entry.functionName ? ` ${e.entry.functionName}` : methodOf(e) ? ` ${methodOf(e)}` : ""}`
const breakdown = (es, per) => {
  const by = {}
  for (const e of es) { const k = kindOf(e), b = (by[k] ??= { n: 0, bytes: 0 }); b.n++; b.bytes += size(e) }
  return Object.entries(by).sort((a, b) => b[1].bytes - a[1].bytes).map(([k, b]) => `${(b.n / per).toFixed(1)} ${k} (${Math.round(b.bytes / per)} B)`).join("; ")
}
const period = (es, from) => {
  const t0 = Date.parse(es[from].entry.timestamp), runs = []
  for (let i = from; i < es.length && Date.parse(es[i].entry.timestamp) < t0 + BEAT; i++) {
    const k = kindOf(es[i]), last = runs.at(-1)
    if (last?.k === k) last.n++; else runs.push({ k, n: 1 })
  }
  return runs.map((r) => (r.n > 1 ? `${r.n}x ${r.k}` : r.k)).join(" > ")
}
console.log(`# beat-cost: the worker per beat: ${breakdown(span, gaps)}`)
console.log(`# beat-cost: the worker's period from its first beat: ${period(wlog, at[0])}`)
console.log(`# beat-cost: the claim agent per beat: ${breakdown(claimSpans, beats)}`)
// (what a beat's invocation entry carries in the claim agent, its fields by served size, largest first; and the
// worker's whole oplog's `Cancelled` entries: the beat's timer ended by the run's end, once a run)
const fields = (e) => Object.entries(e.entry).map(([k, v]) => [k, JSON.stringify(v ?? null).length]).sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n} B`).join(", ")
const startedBeat = claim.log.find((e) => methodOf(e) === "wBeat" && /Started/.test(typeOf(e)))
console.log(`# beat-cost: a beat's AgentInvocationStarted in the claim agent: ${startedBeat === undefined ? "none" : fields(startedBeat)}`)
const cancelled = wlog.filter((e) => typeOf(e) === "Cancelled")
console.log(`# beat-cost: the worker's oplog has ${cancelled.length} Cancelled (${cancelled.map((e) => `#${e.oplogIndex}`).join(", ")}) of ${wlog.length} entries`)
// (the beater's own entries, apart from the rest of the run's: its sleeps (a `wait-for` Start whose request names the
// beat, WORKER_BEAT in nanoseconds), its beats (an `invoke` Start naming wBeat), and every entry that names one of
// those by index (an `End`'s `startIndex`, or any other index field): bc10's worker figure, 20.1 entries a beat, was
// every entry of the worker over the beats' span, its poller's and watcher's included)
const waitFor = wlog.find((e) => typeOf(e) === "Start" && /monotonic-clock::wait-for/.test(e.entry.functionName ?? ""))
console.log(`# beat-cost: a wait-for Start in the worker: ${waitFor === undefined ? "none" : JSON.stringify(waitFor.entry).slice(0, 400)}`)
const beatNs = String(BEAT * 1_000_000)
const sleeps = span.filter((e) => typeOf(e) === "Start" && /monotonic-clock::wait-for/.test(e.entry.functionName ?? "") && JSON.stringify(e.entry).includes(beatNs))
const trig = span.filter((e) => typeOf(e) === "Start" && JSON.stringify(e.entry).includes("wBeat"))
const own = new Set([...sleeps, ...trig].map((e) => Number(e.oplogIndex)))
const refers = (e) => Object.entries(e.entry).some(([k, v]) => k !== "timestamp" && typeof v !== "object" && own.has(Number(v)))
const beater = span.filter((e) => own.has(Number(e.oplogIndex)) || refers(e))
const rest = span.filter((e) => !beater.includes(e))
if (sleeps.length === 0) console.log(`# beat-cost: the beater's own: its sleeps not found (no wait-for Start names ${beatNs} ns); its beats' ${trig.length} Starts and what names them only`)
console.log(`# beat-cost: the beater's own per beat (${sleeps.length} sleeps, ${trig.length} beats found in the span): ${(beater.length / gaps).toFixed(1)} entries (${Math.round(beater.reduce((a, e) => a + size(e), 0) / gaps)} B): ${breakdown(beater, gaps)}`)
console.log(`# beat-cost: the rest of the worker per beat period: ${(rest.length / gaps).toFixed(1)} entries (${Math.round(rest.reduce((a, e) => a + size(e), 0) / gaps)} B): ${breakdown(rest, gaps)}`)
// (the run's other loops, the coordinator 2026-12-28: a router's call of `fnvia`, which calls `fnsleep` for MILLIS, so
// that its worker runs the router-called run's watch and poll and, as a caller, its touch of fnsleep's inbox every
// `CALLER_RENEW`, and fnsleep's worker the worker-called run's watch; each worker's whole oplog over its invocation, per
// beat interval (`WORKER_BEAT`), as the actor-called worker's above. fnsleep's worker is named by its TriggerLog,
// fnvia's by fnsleep's start, whose reply-to names its reader)
const vt = Date.now()
const vr = await fetch(`${base}/fn/fnvia`, { method: "POST", body: JSON.stringify({ fn: "sleep", ms: MILLIS, run: `bcv-${run}` }), headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(MILLIS + 300_000) })
const vtext = await vr.text()
if (vr.status !== 200 || !vtext.includes(`ok ${MILLIS}`)) fail(`the router's fnvia call answered ${vr.status} after ${Date.now() - vt} ms: ${vtext.slice(0, 300)}`)
const vlogged = execFileSync("golem", ["agent", "invoke", "-L", "--format", "json", `TriggerLog("bcv-${run}")`, "list"], { encoding: "utf8" })
const vline = vlogged.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
const vstarted = vline === undefined ? undefined : JSON.parse(JSON.parse(vline).resultJson.value.value).map((e) => typeof e === "string" ? JSON.parse(e) : e).find((e) => e.started)
const sleeperName = typeof vstarted?.agent === "string" ? vstarted.agent.slice(vstarted.agent.indexOf("/") + 1) : undefined
if (sleeperName === undefined) fail("fnvia's fnsleep start named no worker")
const slog = await oplog(sleeperName)
if (slog === undefined) fail(`fnvia's fnsleep worker ${sleeperName} is gone`)
/** The invocation of `log` whose start names `tag`: from its AgentInvocationStarted to the next AgentInvocationFinished. */
const invocationOf = (log, tag) => {
  const i = log.findLastIndex((e) => /AgentInvocationStarted/.test(typeOf(e)) && JSON.stringify(e).includes(tag))
  if (i < 0) return undefined
  const j = log.findIndex((e, k) => k > i && /AgentInvocationFinished/.test(typeOf(e)))
  return log.slice(i, j < 0 ? log.length : j + 1)
}
const sInv = invocationOf(slog, `bcv-${run}`)
if (sInv === undefined) fail(`${sleeperName} has no invocation naming bcv-${run}`)
const callerName = [...JSON.stringify(sInv[0]).matchAll(/ShemFunction\(\\*"(w-[\d-]+)\\*"\)/g)].map((m) => `ShemFunction("${m[1]}")`).find((n) => n !== sleeperName)
if (callerName === undefined) fail(`${sleeperName}'s fnsleep start names no other worker as its reader`)
const vlog = await oplog(callerName)
const vInv = vlog === undefined ? undefined : invocationOf(vlog, `bcv-${run}`)
if (vInv === undefined) fail(`fnvia's worker ${callerName} has no invocation naming bcv-${run}`)
const perInterval = (name, inv) => {
  const ms = Date.parse(inv.at(-1).entry.timestamp) - Date.parse(inv[0].entry.timestamp), n = ms / BEAT
  console.log(`# beat-cost: ${name}'s invocation, ${inv.length} entries over ${Math.round(ms / 1000)} s, per beat interval: ${(inv.length / n).toFixed(1)} entries (${Math.round(inv.reduce((a, e) => a + size(e), 0) / n)} B): ${breakdown(inv, n)}`)
}
perInterval(`a router's fnvia, worker ${callerName}`, vInv)
perInterval(`its fnsleep, worker ${sleeperName}`, sInv)
const aInv = invocationOf(wlog, `bc-${run}`)
if (aInv !== undefined) perInterval(`the actor's fnsleep, worker ${workerName}`, aInv)
console.log(`# beat-cost: ${counted()}`)
console.log(`# beat-cost: ${beats} beats in ${claim.name} over a ${MILLIS / 1000} s call (one each ${BEAT} ms); its worker ${workerName}, ${at.length} entries naming wBeat`)
console.log(`ok - beat-cost: one beat is ${cEntries.toFixed(1)} entries (${Math.round(cBytes)} bytes as served) in the claim agent and ${wEntries.toFixed(1)} entries (${Math.round(wBytes)} bytes) in the worker; a day of an open call is ${perDay} beats: ${Math.round(perDay * cEntries)} entries (${mb(perDay * cBytes)} MiB) in the claim agent and ${Math.round(perDay * wEntries)} (${mb(perDay * wBytes)} MiB) in the worker, before snapshots`)
