// handover-prompt (test.sh, guard part): a router that Golem interrupts in the last moments of its pool inbox's
// watcher's turn, its call the only one in that inbox, has its call ended as promptly as one interrupted mid-turn: a
// turn ends only once the slot's other watcher has taken the watch over (src/shem-golem.ts's TAKEOVER), so no moment
// has no live watch, and nothing is made on the way. Before, a turn let the watch go and a new phantom reaper carried
// it on 500 ms later, the only carrier when no other router polls that inbox: Golem started one 1.6 s after its trigger
// while a deploy's `pool` made reapers, and a router interrupted 30 ms before the release had its call ended 2,071 ms
// after the interrupt (a parallel run, 2026-12-14). Forced here: STREAMS streams, each a hang call at a time whose caller
// goes after DROP (stepped over DROPS, about WATCH_SLICE less Golem's 2 s cleanup timeout, so that Golem interrupts its
// router near the end of the watch turn its first poll started), then QUIET before the next; from before a deploy
// (scripts/deploy.mjs, both components given a new revision by a probe variable in golem.yaml's env, as deploy-check
// does, put back after) to TAIL after it, and SPAN at least. The cases are the routers whose interrupt
// (`interrupt_worker` in Golem's server log) came within EDGE before a watcher of their slot went idle at the end of a
// turn of WATCH_SLICE or more (its `watch` invocation's first record in the same log), no other of this check's calls in
// that slot then; at least MIN_CASES must be made. Each case's end wire (the hangs actor's oplog) must come by the
// steps of the watch's worst case (src/shem-golem.ts's `watchCallers`), judged in order from Golem's server log, not
// in time: sent by a watcher of its slot (not a reaper carrying the watch on); the router read ended by that watcher
// (its first read of it that says so after the last that said running: Golem's status can say ended a few ms before
// its log says the interrupt succeeded), with no read of it after the interrupt that found it running but one (the look under way at
// the interrupt, or else the next, reads it: a look reads every watched router, one host call each, from the one after
// the last the previous look read), and no other router read more than twice ahead of that (two looks, one
// ROUTER_LOOK sleep between); at most two sweeps from the interrupt to the end wire (one due before the look that
// finds it, and the one that sweeps it), and the end wire from the first sweep after the read that found it ended (the
// hangs actor records it once that sweep has run: no other sweep before it). Its
// time is said, and Shem's part of it, Golem's proven part apart (from the oplog of the agent that sent the end wire,
// its invocation context: the time it had an invocation queued and ran none, its reads of a router's status, and its
// pool inbox's queued time while it waited on it, scripts/golem-pauses.mjs), beside SHEM, what those steps take on a
// quiet machine (ROUTER_LOOK, and two sweeps' runs, SWEEP_RUN: 40.7 ms at most, 6.6 ms at the 99th percentile, in a
// deploy on a quiet machine, 995 sweeps, 2026-12-15), not judged by it: on a loaded machine a timer fires late and a
// run takes longer, and Shem's part was 219 ms at load 27.4 with every step in order (no read ahead of the router's,
// one sweep between, 2026-12-15). Before, a router was read only once it had not polled for 300 ms (ROUTER_STALE) by the last
// sweep's account, and a router interrupted just after a poll had its end wire up to 434 ms after its interrupt, Golem's
// apart (a parallel run, 2026-12-14); the hand-over before that slept 500 ms alone. Each case is said with where its
// time went, from the server log: the time since the router's last poll, when a watcher first read it ended, the reads
// of other routers ahead of it, the sweeps between. Every other call is said too, not judged
// (deploy-disconnect-prompt judges them, with deploy-check's proofs).
// Run by test.sh:
//   node scripts/handover-prompt.mjs <run>
import { need } from "./env.mjs"
import { execFileSync, spawn } from "node:child_process"
import { loadavg } from "node:os"
import { readFileSync, renameSync, statSync, writeFileSync } from "node:fs"
import { agentOf, forEachRecord } from "./golem-log.mjs"
import { covered, hostCalls, queuedGaps } from "./golem-pauses.mjs"

const ROUTER_LOOK = 100, SWEEP_RUN = 50, SHEM = ROUTER_LOOK + 2 * SWEEP_RUN, EDGE = 100, MIN_CASES = 3, STREAMS = 6, QUIET = 3000, ACTORS = STREAMS, LEAD = 3000, TAIL = 5000, SPAN = 90_000
const WATCH_SLICE = 5000, TURN = WATCH_SLICE - 200
/** Each stream's caller's time before it goes, stepped over 2,800 ms to 3,600 ms: Golem interrupts the router 2 s after. */
const DROPS = Array.from({ length: 17 }, (_, i) => 2800 + 50 * i)
const run = Number(process.argv[2]) + 90
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const http = need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")
const logPath = need("SHEM_GOLEM_SERVER_LOG")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const fail = (why) => { console.log(`not ok - handover-prompt: ${why}`); process.exit(1) }
const arg = (k) => `arg:{"run":${run * 100 + k}}`
const paths = Array.from({ length: ACTORS }, (_, k) => `${http}/shem/hangs/${encodeURIComponent(arg(k))}`)
const agents = Array.from({ length: ACTORS }, (_, k) => `ShemHangs(${JSON.stringify(arg(k))})`)
const comp = (() => { const o = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(o.slice(o.indexOf("{"))).componentId })()
const logFrom = statSync(logPath).size

// golem.yaml, given a probe value for the deploy and put back after it, whole at once (a new file renamed over it)
const yaml = readFileSync("golem.yaml", "utf8")
const writeYaml = (text) => { writeFileSync(`golem.yaml.${process.pid}.tmp`, text); renameSync(`golem.yaml.${process.pid}.tmp`, "golem.yaml") }
const patched = yaml.replace(/(\n {6}SHEM_GOLEM_API_TOKEN: [^\n]+)/g, `$1\n      SHEM_GOLEM_DEPLOY_PROBE: "${run}"`)
if (patched.split("SHEM_GOLEM_DEPLOY_PROBE").length !== 3) fail("golem.yaml has no env of both components to put the probe in")
let child
for (const s of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(s, () => { child?.kill(s); writeYaml(yaml); process.exit(130) })

for (const p of paths) await fetch(`${p}/open`, { method: "POST", signal: AbortSignal.timeout(60_000) }).then((r) => r.text())
// (the streams, until TAIL after the deploy has returned, SPAN at least)
const t0 = Date.now()
let deployEnded
const streams = Array.from({ length: STREAMS }, (_, k) => (async () => {
  for (let n = k * 4; deployEnded === undefined || Date.now() < Math.max(deployEnded + TAIL, t0 + SPAN); n++) {
    const c = new AbortController()
    setTimeout(() => c.abort(), DROPS[n % DROPS.length])
    await fetch(`${paths[k]}/hang`, { method: "POST", signal: c.signal }).then((r) => r.text()).catch(() => undefined)
    await new Promise((r) => setTimeout(r, QUIET))
  }
})())
await new Promise((r) => setTimeout(r, LEAD))
const deployStarted = Date.now()
writeYaml(patched)
let deployOut = ""
const deployCode = await new Promise((resolve) => {
  child = spawn("node", ["scripts/deploy.mjs", ...(process.env.SHEM_GOLEM_DEPLOY_ARGS ?? "-L").split(" ").filter(Boolean)], { env: process.env })
  child.stdout.on("data", (d) => { deployOut += d })
  child.stderr.on("data", (d) => { deployOut += d })
  child.on("exit", (c, s) => resolve(c ?? s))
})
writeYaml(yaml)
deployEnded = Date.now()
await Promise.all(streams)
if (deployCode !== 0) fail(`the deploy exited ${deployCode}: ${deployOut.split("\n").filter(Boolean).slice(-5).join(" | ")}`)
let open = -1
for (let i = 0; i < 20 && open !== 0; i++) {
  await new Promise((r) => setTimeout(r, 1000))
  const counts = await Promise.all(paths.map((p) => fetch(`${p}/open`, { method: "POST", signal: AbortSignal.timeout(10_000) }).then((r) => r.text()).then(Number, () => -1)))
  open = counts.some((n) => n < 0) ? -1 : counts.reduce((a, b) => a + b, 0)
}
if (open !== 0) fail(`${open} hang calls still open 20 s after the last caller went`)

// the hangs actors' wires: each hang call's handle, slot and router (its invocation context names the agent that sent
// it), and its end wire, with the agent that sent that
const strings = (x, out = []) => { if (typeof x === "string") out.push(x); else if (x && typeof x === "object") for (const v of Object.values(x)) strings(v, out); return out }
const entryOf = (e) => e.entry ?? { type: e.entryType, timestamp: e.timestamp }
const oplog = async (agent, withFn) => {
  const out = []
  for (let from = 1; ;) {
    const j = await fetch(`${api}/v1/components/${comp}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${from}`, { headers: auth, signal: AbortSignal.timeout(10_000) }).then((r) => r.status === 200 ? r.json() : undefined, () => undefined)
    if (j === undefined || (j.entries ?? []).length === 0) break
    out.push(...j.entries.map((e) => withFn ? { t: entryOf(e).timestamp, type: entryOf(e).type, fn: entryOf(e).functionName } : { t: Date.parse(entryOf(e).timestamp), input: strings(entryOf(e).invocation ?? "").join(" ") }))
    if (!j.next) break
    from = j.next.nextOplogIndex
  }
  return out
}
const calls = new Map()
for (const agent of agents) {
  const entries = await oplog(agent, false)
  for (const e of entries) {
    const handle = /\\?"handle\\?":\\?"([^"\\]+)/.exec(e.input)?.[1], slot = /\\?"inbox\\?":\\?"(pool-\d+-\d+)/.exec(e.input)?.[1]
    const router = /ShemHttp\(\)\[[0-9a-f-]+\]/.exec(e.input)?.[0]
    if (handle !== undefined && slot !== undefined && /\\?"method\\?":\\?"hang/.test(e.input) && !calls.has(handle)) calls.set(handle, { slot, router, entries, sent: e.t })
  }
}
for (const [h, c] of calls) {
  const e = c.entries.find((x) => x.input.includes(h) && /\\?"t\\?":\\?"end\\?"/.test(x.input))
  c.end = e?.t
  // (what judged the call gone, as its sender said on the end wire: traced, src/shem-golem.ts's `interrupt`)
  c.why = e === undefined ? undefined : /\\?"why\\?":\\?"(.*?)\\?"[,}]/.exec(e.input)?.[1]?.replace(/\\"/g, '"')
  c.sender = e === undefined ? undefined : /ShemWatcher\(\\?"pool-\d+-\d+\+?\\?"\)|ShemReaper\(\)\[[0-9a-f-]+\]/.exec(e.input)?.[0]?.replace(/\\"/g, '"')
  delete c.entries
}

// Golem's server log since this check began: each router's interrupt, and each watcher's going idle (a turn's end)
await new Promise((r) => setTimeout(r, 1000))
// (read record by record: a deploy's DEBUG log since the check began passed 512 MB, more than one string holds)
const interrupts = new Map(), idles = new Map(), starts = new Map(), seenKeys = new Set()
// (when Golem began each router's interrupt: its call to the executor, before the record that it succeeded)
const attempts = new Map()
// (and where a case's time went: each router's polls of its pool inbox, each watcher's reads of a router's status
// (`get_agent_metadata`, then the status it cached) and its sweeps (an `invoke_and_await` on its pool inbox, to its
// result's drop))
const polls = new Map(), reads = new Map(), sweeps = new Map(), readFrom = new Map(), targetOf = new Map(), sweepFrom = new Map()
// (a watcher's metadata reads with no status record after them, before its next: their times, said for a case whose
// read is not found)
const unpaired = new Map()
const add = (m, k, v) => (m.get(k) ?? m.set(k, []).get(k)).push(v)
const idOf = (s) => /(Shem\w+\(.*?\)(?:\[[0-9a-f-]+\])?)$/.exec(s)?.[1] ?? ""
forEachRecord(logPath, logFrom, (rec) => {
  const who = agentOf(rec) ?? "", to = /^Ensuring local target worker exists, target_agent_id: (\S+)/.exec(rec.msg)
  if (to !== null) targetOf.set(who, idOf(to[1]))
  if (who.startsWith("ShemHttp()") && to !== null && targetOf.get(who).startsWith('ShemInbox("pool-')) add(polls, who, rec.t)
  if (who.startsWith("ShemWatcher(")) {
    if (rec.msg.includes("get_agent_metadata called")) { if (readFrom.has(who)) add(unpaired, who, readFrom.get(who)); readFrom.set(who, rec.t) }
    const st = /^Writing cached agent status for (\S+) to AgentStatusRecord \{ status: (\w+)/.exec(rec.msg)
    if (st !== null && readFrom.has(who)) { add(reads, who, { from: readFrom.get(who), to: rec.t, router: idOf(st[1]), ended: st[2] !== "Running" }); readFrom.delete(who) }
    if (rec.msg.includes("wasm-rpc::invoke_and_await called") && (targetOf.get(who) ?? "").startsWith('ShemInbox("pool-')) sweepFrom.set(who, rec.t)
    if (rec.msg.includes("future-invoke-result::drop called") && sweepFrom.has(who)) { add(sweeps, who, { from: sweepFrom.get(who), to: rec.t }); sweepFrom.delete(who) }
  }
  // (a watcher's `watch` invocation's first record: its turn's start)
  const inv = rec.spans.find((x) => x.includes("invocation::invocation with ") && x.includes("/ShemWatcher(") && /function: "[^"]*\bwatch"/.test(x))
  if (inv !== undefined) {
    const key = /idempotency_key: (\S+?)(?:,|$)/.exec(inv)?.[1], slot = /\/ShemWatcher\(\\?"(pool-\d+-\d+\+?)\\?"\)/.exec(inv)?.[1]
    if (key !== undefined && slot !== undefined && !seenKeys.has(key)) { seenKeys.add(key); starts.set(slot, [...(starts.get(slot) ?? []), rec.t]) }
  }
  if (/^Attempting to call executor,.*op: "interrupt_worker"/.test(rec.msg)) {
    const agent = agentOf(rec)
    if (agent !== undefined) attempts.set(agent, [...(attempts.get(agent) ?? []), rec.t])
    return
  }
  if (/^Call to executor succeeded,.*op: "interrupt_worker"/.test(rec.msg)) {
    const agent = agentOf(rec)
    if (agent !== undefined) interrupts.set(agent, [...(interrupts.get(agent) ?? []), rec.t])
    return
  }
  if (rec.msg.startsWith("Releasing concurrent-agent permit (entering idle)")) {
    const w = /^ShemWatcher\("((pool-\d+-\d+)\+?)"\)$/.exec(agentOf(rec) ?? "")
    // (a turn's end, with its start: the watcher's last `watch` start before it)
    if (w !== null) idles.set(w[2], [...(idles.get(w[2]) ?? []), { t: rec.t, from: (starts.get(w[1]) ?? []).filter((x) => x <= rec.t).at(-1) }])
  }
})

const cases = [], others = [], wrong = []
// (where a case's time went, from the server log: since the router's last poll, when its end wire's sender first read
// it ended, the reads of other routers that sender made ahead of that, and its sweeps between)
const whereWent = (router, i, end, sender) => {
  const last = (polls.get(router) ?? []).filter((t) => t <= i).at(-1), mine = reads.get(sender) ?? []
  // (the read that found it ended: the first of its sender's to, after the last that found it running. Golem's status
  // can say ended before its log says the interrupt succeeded, so a read just before that record may be the one)
  const ofIt = mine.filter((r) => r.router === router), lastRunning = ofIt.filter((r) => !r.ended && r.to <= i + 1e-9).at(-1)
  // (or a read that overlapped Golem's interrupt while it was under way (its status written after the interrupt's call
  // to the executor began, the read begun before the record that it succeeded), whose status record says running, and
  // after which its sender made no other read before its next sweep. No time window: a sweep's end wire for this call
  // comes only from a read that found its router ended (its lease, 10 s, is far from lapsed), and the reads of it after
  // this one found it running, so this read is the one, the status Golem logged then not being what it answered. A
  // later read logged ended is taken first, and the sweeps between the read and the end wire are still judged (at most
  // the one that sends it), so a read followed by a routine sweep, the look's turn over, is not taken for it. Seen:
  // handover-prompt 2026-12-16, a read 0.3 ms after the interrupt's call began, logged running, its sweep 3.9 ms after
  // it, the end wire 11 ms after the interrupt; and one begun 1.3 ms before that call, its status written 2.3 ms after
  // it began, its sweep 5.8 ms after. A sweep on a read with no interrupt under way, the watcher wrong, fails: S11's
  // mutant, a router read running taken as ended once watched 4 s, its end wire 1,072 ms before the interrupt)
  const began = (attempts.get(router) ?? []).filter((t) => t <= i).at(-1)
  const sweepsOf = sweeps.get(sender) ?? []
  const underway = began === undefined ? undefined : ofIt.find((r) => !r.ended && r.to >= began && r.from <= i && (() => {
    const next = sweepsOf.find((s) => s.from >= r.to)
    return next !== undefined && next.from <= end && !mine.some((o) => o !== r && o.from >= r.to && o.from < next.from)
  })())
  const found = ofIt.find((r) => r.ended && (lastRunning === undefined || r.from >= lastRunning.to)) ?? underway
  const ahead = found === undefined ? [] : mine.filter((r) => r.from >= i && r.to <= found.from && r.router !== router)
  const again = found === undefined ? [] : mine.filter((r) => r.from >= i && r.to <= found.from && r.router === router)
  const swept = (sweeps.get(sender) ?? []).filter((s) => s.from >= i && s.to <= end)
  // (the steps out of order: what the watch's worst case does not take)
  const off = []
  if (!/^ShemWatcher\(/.test(sender ?? "")) off.push(`sent by ${sender ?? "an agent not named"}, not a watcher of its slot`)
  if (found === undefined) {
    const bare = (unpaired.get(sender) ?? []).filter((t) => t >= i - EDGE && t <= end).map((t) => `${Math.round(t - i)} ms`)
    const theirs = ofIt.map((r) => `${Math.round(r.from - i)} ms to ${Math.round(r.to - i)} ms ${r.ended ? "ended" : "running"}`)
    off.push(`its sender read it ended in no read after the interrupt (its reads of it, from the interrupt: ${theirs.join(", ") || "none"}; its metadata reads with no status record from ${EDGE} ms before the interrupt to the end wire: ${bare.join(", ") || "none"})`)
  }
  else {
    if (again.length > 1) off.push(`${again.length} reads of it after the interrupt found it running, more than one look's`)
    const most = Math.max(0, ...[...Map.groupBy(ahead, (r) => r.router).values()].map((x) => x.length))
    if (most > 2) off.push(`a router read ${most} times ahead of it, more than two looks'`)
    const between = (sweeps.get(sender) ?? []).filter((s) => s.from >= found.to && s.to <= end)
    // (the sweep that sent the end wire is one of them: the hangs actor records the wire after the sweep has run)
    if (between.length > 1) off.push(`${between.length} sweeps after the read that found it ended before its end wire, not only the one that sent it`)
  }
  if (swept.length > 2) off.push(`${swept.length} sweeps between the interrupt and the end wire, more than two`)
  // (the sweep after the read that found it ended: the one that sent its end wire, by the order judged above)
  const next = found === undefined ? undefined : (sweeps.get(sender) ?? []).find((s) => s.from >= found.to)
  return { off: [...off], text: `${last === undefined ? "no poll of it seen" : `${Math.round(i - last)} ms after its last poll`}, read ended ${found === undefined ? "in no read of its sender's" : `${Math.round(found.to - i)} ms after the interrupt${found === underway ? ` (a read during the interrupt, which began ${Math.round(began - i)} ms from it, its status logged running, no other read before its sweep)` : ""}`}, ${ahead.length} reads of other routers ahead of that, ${again.length} of it, ${swept.length} sweeps between${next === undefined ? "" : `, the next sweep ${Math.round(next.from - i)} ms to ${Math.round(next.to - i)} ms after the interrupt`}` }
}
const proofs = new Map()
// (each read said as it starts: a pool inbox's oplog runs to hundreds of pages, and the run's progress deadline is 3 min)
const proof = async (agent) => proofs.get(agent) ?? (console.log(`# handover-prompt: reading ${agent}'s oplog`), proofs.set(agent, await oplog(agent, true)), proofs.get(agent))
for (const [h, c] of calls) {
  const at = c.router === undefined ? undefined : interrupts.get(c.router)
  if (at === undefined || at.length !== 1) continue
  if (c.end === undefined) { wrong.push(`${h} in ${c.slot}: no end wire`); continue }
  const ms = c.end - at[0]
  // (a turn of WATCH_SLICE or more that ended within EDGE after the interrupt, the call alone in its slot then)
  const edge = (idles.get(c.slot) ?? []).find((x) => x.t >= at[0] && x.t - at[0] <= EDGE && x.from !== undefined && x.t - x.from >= TURN)?.t
  const alone = ![...calls].some(([o, d]) => o !== h && d.slot === c.slot && d.sent <= at[0] && (d.end ?? Infinity) >= at[0])
  if (edge === undefined || !alone) { others.push(ms); continue }
  // (Golem's proven part, from the oplog of the agent that sent the end wire, and its inbox's while it waited on it)
  let golem = 0
  if (c.sender !== undefined) {
    const sender = await proof(c.sender), inbox = await proof(`ShemInbox(${JSON.stringify(c.slot)})`)
    const onInbox = hostCalls(sender, /invoke_and_await/)
    const inboxPauses = queuedGaps(inbox).flatMap((p) => onInbox.map((x) => ({ from: Math.max(p.from, x.from), to: Math.min(p.to, x.to) })).filter((x) => x.to > x.from))
    golem = Math.round(covered([...queuedGaps(sender), ...hostCalls(sender, /get_agent_metadata/), ...inboxPauses], at[0], c.end))
  }
  const went = whereWent(c.router, at[0], c.end, c.sender)
  // (and by its sender's own account, on the end wire, traced: the read that found it ended is the look before a sweep
  // that took it as gone (`told`, the call in that sweep's `gone`), made after the router's last poll and no later than
  // the end. Golem's log does not always show that read's answer: it logs the status it cached
  // (`worker_service.rs`, "Writing cached agent status"), and its metadata read folds the oplog on from there
  // (`calculate_last_known_status_with_checkpoint`), so a read that answered Interrupted can be logged as Running, or
  // not at all: 2 of 18 cases, 2026-12-15, each ended 7 ms after its interrupt by such a sweep. An end as `lapsed`, or
  // not said, is not the watch's steps: the router's lease had not lapsed)
  const told = /^told: sweep \S+ at (\d+), now (\d+), last poll (\d+), gone \[([^\]]*)\]/.exec(c.why ?? "")
  if (told === null) went.off.push(`ended as ${c.why ?? "not said"}, not by a look of its sender's that read its router ended`)
  else if (!told[4].split(" ").includes(h)) went.off.push(`ended by a sweep whose gone was [${told[4]}], not it`)
  else if (Number(told[1]) < Number(told[3]) || Number(told[1]) > c.end) went.off.push(`ended by a sweep at ${told[1]}, not between its last poll (${told[3]}) and its end wire (${Math.round(c.end)})`)
  else went.off = went.off.filter((o) => o !== "its sender read it ended in no read after the interrupt")
  if (c.sender !== undefined && !c.sender.includes(`"${c.slot}"`) && !c.sender.includes(`"${c.slot}+"`)) went.off.push(`sent by ${c.sender}, not a watcher of ${c.slot}`)
  cases.push({ h, slot: c.slot, ms: Math.round(ms), golem, shem: Math.round(ms - golem), before: Math.round(edge - at[0]), sender: c.sender, went: `${went.text}; ended as ${c.why ?? "not said"}`, off: went.off })
}
const span = (xs) => xs.length === 0 ? "none" : `${Math.round(Math.min(...xs))} ms to ${Math.round(Math.max(...xs))} ms`
console.log(`# handover-prompt: ${calls.size} hang calls, the deploy ${Math.round((deployEnded - deployStarted) / 1000)} s; ${cases.length} routers interrupted within ${EDGE} ms of the end of a turn of ${TURN} ms or more of their watcher's, alone in their slot: ${cases.map((x) => `${x.slot} ${x.before} ms before it, end wire ${x.ms} ms after (${x.golem} ms Golem's, by ${x.sender ?? "?"}; ${x.went})`).join("; ") || "none"}; the ${others.length} others' end wires ${span(others)} after their interrupt`)
for (const x of cases) if (x.off.length > 0) wrong.push(`${x.h} in ${x.slot}: its router interrupted ${x.before} ms before its watcher's turn ended, its end wire ${x.ms} ms after (sent by ${x.sender ?? "an agent not named"}), not by the watch's steps: ${x.off.join("; ")} (${x.went}; ${x.golem} ms of it proven Golem's, ${x.shem} ms Shem's)`)
if (cases.length < MIN_CASES) wrong.push(`${cases.length} routers interrupted alone in their slot within ${EDGE} ms of a turn's end, not at least ${MIN_CASES}: the case was not made`)
if (wrong.length > 0) fail(wrong.join("; "))
console.log(`ok - handover-prompt: ${cases.length} routers interrupted alone in their slot within ${EDGE} ms of their watcher's turn's end, during a deploy, each call's end wire sent by the watch's steps, ${span(cases.map((x) => x.ms))} after the interrupt, Shem's part ${span(cases.map((x) => x.shem))} (${SHEM} ms on a quiet machine, ${loadavg()[0].toFixed(1)} load now)`)
