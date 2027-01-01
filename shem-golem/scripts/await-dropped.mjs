// Ticket 32, the replay hang (2026-12-23, the bug package's G69): a worker whose history holds a run's cancel await
// (`awaitOwn` of `cancelOf`), completed by the run's own release, is interrupted inside a later run and resumed. Since
// decision 698 a pooled worker snapshots at the end of every invocation (`everyN(1)`), so the resume restores it from
// the snapshot after the previous run and replays only the later run's own entries: the check is that restore
// (decision 698's restore check, the coordinator's ruling: with C3 every resume restores from a snapshot). A round
// counts when its worker's oplog holds a `Snapshot` after its previous invocation's end. `await-dropped-restore`: from
// the resume until the run's end, every one of Golem's recoveries of the worker (its server log, SHEM_GOLEM_SERVER_LOG,
// each "Replay state" record naming it) stands at or past that snapshot, and none abandons a snapshot ("Abandoning
// periodic snapshot": the replay from it diverged, and Golem fell back to an earlier snapshot or to the whole oplog,
// decision 699). Golem's first recovery may stand at the snapshot and a later one, after the divergence, at the start:
// the first alone does not show the restore held. A server log not read fails the check: not made. And the later run
// must end within BOUND. Mutant `restore-drops-winc` (receipt-retention-mutants.mjs: the worker's snapshot drops its
// incarnation, so the replayed run draws a key the oplog does not hold there) is caught by the snapshot abandoned:
// the fallback replays the whole oplog and redraws the same incarnation, so nothing else of the run shows it (decision
// 699; offline, snapshot-check.ts's worker-snapshot-round-trip names the field). Each round prints the replay's length
// (entries from the snapshot to the resume), the snapshot's size and time (from its previous invocation's end), and
// each recovery's index.
// `await-dropped-incarnation`: after each counted round, a run sent by hand to its worker addressed to an incarnation
// not its own (its slot, claim agent and generation as its slot has them) is refused by the worker by name (ShemLog
// `worker-stale`), and the incarnation the refusal names as the worker's is the one its slot holds for it: the
// restored worker is the incarnation its slot addresses. The refused run runs nothing and moves no generation of the
// worker's (`last` is kept only once a run is taken); the worker's `wSeen` tells the slot the incarnation it holds.
//
// Each of ROUNDS rounds: PRIME calls of `later.plan` (an actor's call of a function, so each run has a cancel await,
// ended as above), then one `plan` that triggers `note` (a 6 s wait) on a pooled worker. Its worker's oplog must hold
// such an await in an earlier invocation (scripts/call-judges.mjs's ownAnsweredAwaits, with its offline cases) and no
// snapshot; a round whose worker does not is not counted, said. The worker is interrupted while `note` waits (an
// `Interrupted` entry inside note's run, by its key), resumed, and `note` must report its end within BOUND.
// Fails if any counted round's run did not end, or if no round was counted (the case was not made). And the property
// that rules the dropped await out (decision 692): in every own-answered await of each round's worker, no other host
// call comes between the completion and the await's return (`between`, call-judges.mjs), as run c's 7 each had: the
// run joins its cancel await right after completing it, so the delivery is not left to scheduling. An await whose host
// call started after its completion (`early`) is lawful and counted, not failed (decision 713: its import's future is
// first polled by wasm-rquickjs's spawner, after the synchronous `complete_promise`, and the marker answers it at once).
// The hazard is failed: an await with no End in a finished invocation, or in one whose own completion failed (what a
// failure handed to the code would leave; Golem 1.6.5 traps the invocation instead, decision 718), `blockedOwnAwaits`.
// Run by test.sh's shared part (8 rounds), or alone: node scripts/golem-server.mjs --prebuilt -- node scripts/await-dropped.mjs [rounds]
import { need } from "./env.mjs"
import { execFileSync } from "node:child_process"
import { closeSync, existsSync, openSync, readSync, statSync } from "node:fs"
import { items } from "./oplog-items.mjs"
import { blockedOwnAwaits, ownAnsweredAwaits, runOfMark } from "./call-judges.mjs"
import { envelope } from "./envelope.mjs"
import { slotOf } from "./pool-slots.mjs"
import { logEntriesOf } from "./shem-log.mjs"
import { followLog, ownOf, ownSignal, untilOwn } from "./creations.mjs"

const ROUNDS = Number(process.argv[2] ?? 8)
const PRIME = 12
const BOUND = 30_000
/** From the hand-sent run to its refusal in ShemLog `worker-stale`: one invocation of the worker and one trigger of
 *  the log, a few hundred ms on a server running this alone (2026-12-23); bounded at 30 s, as a run's start is. */
const REFUSED_BOUND = 30_000
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const auth = { authorization: `Bearer ${token}` }
const component = (() => { const o = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(o.slice(o.indexOf("{"))).componentId })()
const workerPath = (agent) => `${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// (ticket 467: the router requests' bounds are net of the time Golem spent creating their routers, scripts/creations.mjs:
// a probe here went unanswered for 60 s on ticket 289's shared server, its creations 12 to 17 s each)
followLog()
const planUrl = `${base}/later/${encodeURIComponent("arg:")}/plan`, staleUrl = `${base}/~log/worker-stale`
const plan = async (run, n, delay, wait) => {
  const r = await fetch(planUrl, { method: "POST", body: JSON.stringify({ run, n, delay, wait }), signal: ownSignal(60_000, ownOf(planUrl)) })
  const text = await r.text()
  if (r.status !== 200) throw new Error(`plan answered ${r.status}: ${text.slice(0, 200)}`)
  return JSON.parse(text)
}
const log = (run) => {
  const out = execFileSync("golem", ["agent", "invoke", "-L", "--format", "json", `TriggerLog("${run}")`, "list"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  const line = out.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  if (line === undefined) throw new Error(`no result in: ${out.slice(0, 300)}`)
  return JSON.parse(JSON.parse(line).resultJson.value.value)
}
const oplogOf = async (agent) => {
  const all = []
  for (let from = 1; ;) {
    const r = await fetch(`${workerPath(agent)}/oplog?count=200&from=${from}`, { headers: auth, signal: AbortSignal.timeout(60_000) })
    if (r.status !== 200) throw new Error(`the oplog of ${agent} from ${from}: ${r.status} ${(await r.text()).slice(0, 200)}`)
    const j = await r.json()
    all.push(...items(j.entries))
    if (!j.next || j.entries.length === 0) return all
    from = j.next.nextOplogIndex
  }
}
const statusOf = (agent) => fetch(workerPath(agent), { headers: auth, signal: AbortSignal.timeout(10_000) }).then((r) => r.json()).then((j) => j.status ?? j.metadata?.status, () => "unread")
const until = async (ms, f) => { const deadline = Date.now() + ms; while (!(await f())) { if (Date.now() > deadline) return false; await sleep(250) } return true }

let counted = 0, hung = 0, skipped = 0, judged = 0
const stuck = [], crossed = [], unmatched = [], early = [], blocked = [], restoredBefore = [], incarnations = []
/** Golem's recoveries of `agent` from `since` on, as its server log (SHEM_GOLEM_SERVER_LOG, the last 64 MB) records them:
 *  each record (a timestamped line and the `at`/`in` lines under it) that names the agent, a "Replay state" giving
 *  its `last_replayed_index` (`replays`) and an "Abandoning periodic snapshot" its reason (`abandoned`). Undefined if
 *  the log is not read. */
const recoveriesOf = (agent, since) => {
  const path = process.env.SHEM_GOLEM_SERVER_LOG
  if (path === undefined || !existsSync(path)) return undefined
  const size = statSync(path).size, n = Math.min(size, 64 * 1024 * 1024), fd = openSync(path, "r"), buf = Buffer.alloc(n)
  readSync(fd, buf, 0, n, size - n)
  closeSync(fd)
  const inner = /\("([^"]+)"\)/.exec(agent)?.[1] ?? agent
  const replays = [], abandoned = []
  let record = []
  const take = () => {
    const text = record.join("\n")
    record = []
    if (!text.includes(inner)) return
    const t = Date.parse(/(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z)/.exec(text)?.[1] ?? "")
    if (!(t >= since - 50)) return
    const i = text.includes("Replay state") ? /last_replayed_index: AtomicOplogIndex\((\d+)\)/.exec(text)?.[1] : undefined
    if (i !== undefined) replays.push(Number(i))
    if (text.includes("Abandoning periodic snapshot")) abandoned.push(/Abandoning periodic snapshot, error: ([^\n]*)/.exec(text)?.[1]?.slice(0, 160) ?? "")
  }
  for (const line of buf.toString("utf8").replace(/\x1b\[[0-9;]*m/g, "").split("\n")) {
    if (/^\s*\d{4}-\d\d-\d\dT/.test(line)) take()
    record.push(line)
  }
  take()
  return { replays, abandoned }
}
/** A run sent by hand to `agent`, addressed to an incarnation not its own and otherwise as its slot addresses it:
 *  answers the incarnation its refusal names as the worker's, and the slot's, or what came instead. */
const incarnationOf = async (agent, round) => {
  const { agent: claim, i } = slotOf(agent)
  const o = execFileSync("golem", ["agent", "invoke", "-L", "--format", "json", claim, "workers"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  const { incarnation, workers } = JSON.parse(JSON.parse(o.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))).resultJson.value.value)
  const w = workers[String(i)]
  const handle = `ad-inc-${process.pid}-${round}`
  const wire = { t: "call", handle, name: "stamp", argument: { run: `${handle}-s`, n: 1 }, key: `${handle}-key`, replyTo: { kind: "void" }, worker: { agent: claim.slice('ShemInbox("'.length, -2), inc: incarnation, i, gen: w.gen, winc: `not-${w.winc}` } }
  execFileSync("golem", ["agent", "invoke", "-L", "--trigger", agent, "run", ...envelope({ wire: JSON.stringify(wire) })], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  let mine = []
  await untilOwn("the refusal", async () => {
    const r = await fetch(staleUrl, { method: "POST", signal: ownSignal(30_000, ownOf(staleUrl)) })
    mine = r.status === 200 ? logEntriesOf(await r.text()).filter((e) => e.text.includes(handle)) : []
    return mine.length > 0 ? true : undefined
  }, REFUSED_BOUND, ownOf(staleUrl)).catch((e) => { if (String(e?.message).startsWith("the refusal: not within")) return false; throw e })
  const own = /not this worker's ([^:]+): refused, not run/.exec(mine.find((e) => e.text.startsWith("the run of "))?.text ?? "")?.[1]
  return { own, slot: w.winc, said: mine.map((e) => e.text).join(" | ").slice(0, 300) }
}
for (let round = 1; round <= ROUNDS; round++) {
  const run = `ad-${process.pid}-${round}`
  for (let k = 0; k < PRIME; k++) await plan(`${run}-p${k}`, 1, 0, 0)
  await plan(`${run}-b`, 2, 500, 6000)
  let started
  if (!(await until(20_000, async () => { started = log(`${run}-b`)[0]; return started !== undefined }))) { console.log(`not ok - await-dropped: round ${round}'s note did not start within 20000 ms`); process.exit(1) }
  const agent = started.agent
  const key = `tk-${run}-b-2`
  const before = await oplogOf(agent)
  const mine = runOfMark(before, key, undefined, agent)
  if (mine.refusal) { console.log(`not ok - await-dropped: round ${round}: ${mine.refusal}`); process.exit(1) }
  const all = ownAnsweredAwaits(before)
  const earlier = all.filter((a) => a.invocation < Number(mine.inv?.start?.oplogIndex ?? Infinity))
  judged += all.length
  for (const a of all.filter((x) => x.unmatched === true)) unmatched.push(`${agent} await ${a.await} (End ${a.end}) answered the release of promise ${a.promise}, which no completion of its invocation completed`)
  for (const a of all.filter((x) => x.early === true)) early.push(`${agent} await ${a.await} of promise ${a.promise} started after its completion ${a.complete} (End ${a.end})`)
  for (const b of blockedOwnAwaits(before)) blocked.push(`${agent} await ${b.await} (invocation ${b.invocation}): ${b.why}`)
  for (const a of all.filter((x) => x.between.length > 0)) crossed.push(`${agent} await ${a.await} (completed ${a.complete}, End ${a.end}): ${a.between.length} host calls between, first ${a.between[0]}`)
  const noteStart = Number(mine.inv?.start?.oplogIndex ?? Infinity)
  const prevEnd = before.filter((e) => e.entry?.type === "AgentInvocationFinished" && e.oplogIndex < noteStart).at(-1)
  const snap = prevEnd === undefined ? undefined : before.find((e) => e.entry?.type === "Snapshot" && e.oplogIndex > prevEnd.oplogIndex && e.oplogIndex < noteStart)
  if (earlier.length === 0 || snap === undefined) {
    skipped++
    console.log(`# await-dropped: round ${round} not counted: ${agent} has ${earlier.length} own-answered awaits before note's run and ${snap === undefined ? "no snapshot" : "a snapshot"} after its previous invocation's end`)
    await until(20_000, async () => log(`${run}-b`).some((e) => e.done))
    continue
  }
  const at = Date.now()
  const hit = await fetch(`${workerPath(agent)}/interrupt`, { method: "POST", headers: auth, signal: AbortSignal.timeout(10_000) })
  if (hit.status !== 200) { console.log(`not ok - await-dropped: round ${round}'s interrupt answered ${hit.status}`); process.exit(1) }
  if (!(await until(5_000, async () => runOfMark(await oplogOf(agent), key, at - 50, agent).interrupted === true))) {
    skipped++
    console.log(`# await-dropped: round ${round} not counted: the interrupt did not land inside note's run (${key}) of ${agent}`)
    await fetch(`${workerPath(agent)}/resume`, { method: "POST", headers: auth, signal: AbortSignal.timeout(10_000) })
    await until(20_000, async () => log(`${run}-b`).some((e) => e.done))
    continue
  }
  const atResume = (await oplogOf(agent)).length
  const resumedAt = Date.now()
  const back = await fetch(`${workerPath(agent)}/resume`, { method: "POST", headers: auth, signal: AbortSignal.timeout(10_000) })
  if (back.status !== 200) { console.log(`not ok - await-dropped: round ${round}'s resume answered ${back.status}`); process.exit(1) }
  counted++
  const t0 = Date.now()
  const ended = await until(BOUND, async () => log(`${run}-b`).some((e) => e.done))
  const endedMs = Date.now() - t0
  const snapMs = Date.parse(snap.entry.timestamp) - Date.parse(prevEnd.entry.timestamp), snapSize = JSON.stringify(snap.entry).length
  const rec = recoveriesOf(agent, resumedAt)
  if (rec === undefined) restoredBefore.push(`${agent} (round ${round}): no server log read (SHEM_GOLEM_SERVER_LOG), so its restore is not shown`)
  else if (rec.replays.length === 0) restoredBefore.push(`${agent} (round ${round}): no recovery of it in the server log after the resume`)
  else if (rec.abandoned.length > 0 || rec.replays.some((x) => x < snap.oplogIndex)) restoredBefore.push(`${agent} (round ${round}): its recoveries after the resume stood at ${rec.replays.join(", ")}, its snapshot at ${snap.oplogIndex}${rec.abandoned.length > 0 ? `; Golem abandoned its snapshot ${rec.abandoned.length} times (first: ${rec.abandoned[0]})` : ""}`)
  if (ended) {
    const inc = await incarnationOf(agent, round)
    if (inc.own === undefined || inc.own !== inc.slot) incarnations.push(`${agent} (round ${round}): ${inc.own === undefined ? `no refusal by the worker naming its incarnation within ${REFUSED_BOUND} ms (${inc.said || "nothing in worker-stale"})` : `the worker is ${inc.own}, its slot addresses ${inc.slot}`}`)
    console.log(`# await-dropped: round ${round}: ${agent}, ${earlier.length} own-answered awaits before it (first at ${earlier[0].await}), its snapshot at ${snap.oplogIndex} (${snapSize} chars, ${snapMs} ms after its previous run's end), ${atResume} entries at the resume, a replay of ${atResume - snap.oplogIndex} entries from it (its recoveries at ${rec?.replays.join(", ") || "none read"}${(rec?.abandoned.length ?? 0) > 0 ? `, ${rec.abandoned.length} snapshots abandoned` : ""}); its run ended ${endedMs} ms after the resume; its incarnation ${inc.own ?? "not said"}, its slot's ${inc.slot}`)
    continue
  }
  hung++
  const now = await oplogOf(agent)
  stuck.push(`${agent} (round ${round})`)
  console.log(`# await-dropped: round ${round}: ${agent}'s run did not end within ${BOUND} ms of its resume: its oplog ${atResume} entries at the resume, ${now.length} now, its status ${JSON.stringify(await statusOf(agent))}; own-answered awaits before it at ${earlier.map((a) => `${a.await} (completed ${a.complete}, End ${a.end})`).join(", ")}`)
}
console.log(`# await-dropped: ${ROUNDS} rounds, ${counted} counted, ${skipped} not counted, ${hung} hung; ${judged} own-answered awaits judged, ${crossed.length} with a host call between their completion and their return`)
for (const c of crossed.slice(0, 10)) console.log(`# await-dropped:   ${c}`)
let orderFailed = false
if (judged === 0) { orderFailed = true; console.log("not ok - await-dropped-order: no own-answered await was judged: the case was not made") }
else if (unmatched.length > 0) { orderFailed = true; console.log(`not ok - await-dropped-order: ${unmatched.length} of ${judged} own-answered awaits name a promise no completion of theirs completed (first: ${unmatched[0]}): the judge cannot pair them`) }
else if (blocked.length > 0) { orderFailed = true; console.log(`not ok - await-dropped-order: ${blocked.length} awaits block, or may (first: ${blocked[0]}): an own await must not be left open past its run's end, nor after its release's completion failed (decision 713)`) }
else if (crossed.length > 0) { orderFailed = true; console.log(`not ok - await-dropped-order: ${crossed.length} of ${judged} own-answered awaits had another host call between their completion and their return (first: ${crossed[0]}): the delivery was left to scheduling`) }
else console.log(`ok - await-dropped-order: ${judged} own-answered awaits, each returned right after its completion (${early.length} started after it, lawful: decision 713), none blocked`)
if (counted === 0) { console.log("not ok - await-dropped: no round was counted: the case was not made"); process.exit(1) }
let restoreFailed = false
if (restoredBefore.length > 0) { restoreFailed = true; console.log(`not ok - await-dropped-restore: ${restoredBefore.length} of ${counted} resumed workers were not shown restored from their snapshot (replayed from before it, or their snapshot abandoned): ${restoredBefore.join("; ")}`) }
else console.log(`ok - await-dropped-restore: ${counted} resumed workers, each recovered at or past its snapshot, none abandoned`)
if (incarnations.length > 0) { restoreFailed = true; console.log(`not ok - await-dropped-incarnation: ${incarnations.length} resumed workers are not the incarnation their slot addresses: ${incarnations.join("; ")}`) }
else if (counted > hung) console.log(`ok - await-dropped-incarnation: ${counted - hung} resumed workers, each refusing a run to another incarnation by naming its own, its slot's`)
if (restoreFailed) process.exit(1)
if (hung > 0) { console.log(`not ok - await-dropped: ${hung} of ${counted} resumed workers' runs did not end within ${BOUND} ms: ${stuck.join(", ")}`); process.exit(1) }
console.log(`ok - await-dropped: ${counted} workers with an own-answered await in their history, interrupted and resumed, each ended its run within ${BOUND} ms`)
process.exit(orderFailed ? 1 : 0)
