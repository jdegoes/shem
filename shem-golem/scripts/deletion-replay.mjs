// What a deletion does to a durable agent Golem replays, and what an agent can learn without a call (Invariant R's two
// assumptions, read in Golem 1.6.4's source and checked here):
// - DR-1: a call a durable agent completed to an agent deleted since is not made again when the caller is replayed. A
//   worker (`replaycheck`) calls `hrcounter.next`, its call inbox (`wk-…`, read from the worker's oplog) a slot of a
//   pool inbox, freed once the call has ended (decision 591: never deleted, with deletion on or off); the worker then
//   parks on a Golem promise of its own, no call under way. Once that slot is freed, the worker is interrupted and resumed (Golem replays it), and its promise completed: it answers, never failed for
//   good with "RPC target activation fingerprint changed during replay" (a call under way at the stop is made again,
//   and is so failed: receipt-retention-reader-lapsed's `go-no-relay` mutant).
// - DR-2: an agent reads another agent's metadata without making it (`getAgentMetadata`, a host call): absent for an
//   id never made, of its own component's actor type and of another component's; and an `init` triggered to a new
//   created id has made its agent once the trigger returns (Golem's `create_demand` makes the callee before it queues
//   the invocation; deploy-check's deploy-init-creates checks it while a deploy holds creations). By the traced
//   `probe` of a phantom `ShemReaper`.
// - DR-3: no agent is ever made that holds no actor (Invariant R): an actor's call (`idcaller`) of a created id never
//   created hears interruption, and Golem knows no agent of that id, at once; one of an argument key spelled otherwise
//   than the definition spells it reaches its actor, and no agent of the key as misspelled is made; the router's
//   `exists` of an id never created makes none either. A sender reads an agent's metadata before it calls it, and
//   sends no wire to one not there (the `go-no-presence` mutant, every wire sent at once, makes the agent).
// - DR-4: that wire goes through no relay (Invariant Q's step 2f): the sender's own oplog, read by the CLI (which names
//   an RPC's target and method), shows no call of its component's reaper, `ShemReaper`, for the call of an id never
//   created, which answers interruption. The `relay-kept` mutant (`deliverTo` as before step 2f, a wire to an agent not
//   there handed to the reaper's `forward`, awaited) has the reaper in that oplog.
// - DR-5: a sender's presence cache lives in its persisted state, so a turn it answered replays from a snapshot as it
//   ran: an `idcaller` that has seen a created `hrcounter` there sends to it from its cache, then, in the same turn, to
//   a key it finds absent and is held on (traced, `x-shem-test-send-hold-30000`: 30 s, past the 25 s bound on seeing
//   that read in its oplog, and short enough that the turn's silence, the time to see the read and the hold after the
//   resume, stays under the mid-call bound, 68 s, as a real turn's does: each awaited host call of a turn waits at
//   most `FIRST_START`, 60 s, with a sign of life before it (src/turn-beat.ts), and a hold of 90 s, longer than any
//   lawful call, had the live turn taken as lost, decision 776); its agent interrupted and resumed while held (Golem replays this turn), it answers
//   both, is not failed, and was recovered from a snapshot whose replay agreed with its oplog. Golem 1.6.4 abandons a
//   snapshot whose replay diverges, silently, and replays from an earlier baseline (the whole history at last), so no
//   outcome shows a divergence; its event stream does ("failed to load snapshot …"), and the check reads it there. The
//   `cache-in-memory` mutant (the cache kept in memory) diverges after the snapshot and fails it.
// - DR-6 to DR-13: each said at its check. A function call's worker is pooled and never deleted (decision 598): DR-6
//   to DR-9 read the call's handle from its worker's claim slot while it runs, and check that slot freed of it after
//   its run, with deletion on or off, where they checked its worker deleted before. A call's inbox is a slot of a pool inbox (decision 591), freed, never deleted, with
//   deletion on or off: DR-1, DR-9, DR-10 and DR-12 check its slot freed either way. DR-11 is gone (a pool inbox
//   deleted by hand: pool-inbox-deleted, on a server of its own).
// Usage: node scripts/deletion-replay.mjs <run> <other component id> (the server's environment: test.sh, golem-server).
import { need } from "./env.mjs"
import { notFailed } from "./agent-state.mjs"
import { items } from "./oplog-items.mjs"
import { oplogEntries } from "./oplog-cursor.mjs"
import { deleting, WAITS_ON_DELETION } from "./deletion.mjs"
import { heldAt, heldIn, workerSlot } from "./pool-slots.mjs"
import { apartCall, otherCallsOf, releaseLineOf, steadyRunOf } from "./call-judges.mjs"
import { writeEvidence } from "./evidence.mjs"
import { answerOwn, followLog, ownOf, ownSignal, untilOwn } from "./creations.mjs"
import assert from "node:assert/strict"
import { execFile, execFileSync } from "node:child_process"
import { agentOwn, routeOwn } from "./route-own.mjs"

const run = Number(process.argv[2])
const other = process.argv[3]
// (DR-2 reads the other component's agents by its id, which test.sh passes; a run given none (`none`, as test.sh
// passes when it finds no such component, or no argument) fails DR-2 saying so, not with Golem's 400 for a component
// named "none": ticket 524's live run, whose launcher passed `none`)
const otherGiven = other !== undefined && other !== "" && other !== "none"
const http = need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")
const mainBase = `${http}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const mainComponent = (() => { const o = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(o.slice(o.indexOf("{"))).componentId })()
let failed = false
/** The pool inbox a check holds (DR-7, DR-10: its `hold`), while the hold is live, else undefined. Every router call
 *  is refused by name meanwhile (`routed`): a router call's reply slot may hash into the held inbox (`poolInboxOf` in
 *  src/shem-golem.ts, about 1 in 16) and wait out the hold with it, as DR-7's go latch's release, through the router,
 *  did in the landing's first full run (2026-12-22): released only once the hold had ended, the owner's send could not
 *  queue behind it, and the case was not made. While a hold is live a check uses Golem's REST API and CLI alone. */
let holding
/** The router calls refused while a hold was live, each by its path: each held check fails on any of its own hold's
 *  (emptied as its hold begins: under mutant router-in-hold, DR-7's refusal failed DR-10 too). */
const breaches = []
const routed = (url, init) => {
  if (holding === undefined) return fetch(url, init)
  const b = `a router call while a hold of ${holding} is live: ${String(url).slice(mainBase.length)}`
  breaches.push(b)
  return Promise.reject(new Error(b))
}
/** The checks to run, by their tag (`SHEM_DR_ONLY=DR-5`, comma-separated), or every check. */
const only = process.env.SHEM_DR_ONLY?.split(",")
/** The skip line of a check, or of a check's tail, that needs helpers deleted, with deletion off; whether skipped. */
const skipped = (name) => {
  if (deleting || (only !== undefined && !only.includes(name.split(" ")[0]))) return !deleting
  console.log(`skip - ${name}: ${WAITS_ON_DELETION}`)
  return true
}
const check = async (name, f) => {
  if (only !== undefined && !only.includes(name.split(" ")[0])) return
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
/** Whether an answer is a 503 NotStarted whose call never ran (`ran: false`), as every router answers it (decision
 *  635: `{ defect, unavailable: { kind, name, reason, ran } }`). */
const notStartedUnrun = (status, text) => {
  if (status !== 503) return false
  try { const b = JSON.parse(text); return b?.unavailable?.ran === false && b?.unavailable?.reason?._tag === "NotStarted" } catch { return false }
}
// (its own check, before any server call: only that answer is "not yet"; one that ran, another reason, or another
// status is not)
{
  const body = (ran, tag) => JSON.stringify({ error: "x", ran, unavailable: { kind: "function", name: "f", reason: { _tag: tag }, ran } })
  const cases = [[503, body(false, "NotStarted"), true], [503, body(true, "NotStarted"), false], [503, body(false, "Overloaded"), false], [500, body(false, "NotStarted"), false], [503, "not json", false]]
  for (const [status, text, want] of cases) if (notStartedUnrun(status, text) !== want) { console.log(`not ok - deletion-replay: notStartedUnrun(${status}, ${text}) is not ${want}`); process.exit(1) }
}
/** Golem's mid-call bound (src/shem-golem.ts's \`MID_CALL_BOUND\`, \`FIRST_START\` + \`IN_RUN_CAP\`): 68 s. */
const MID_CALL_BOUND = 68_000
// (ticket 467: a wait on the check's own requests, `own` (scripts/creations.mjs), is bounded net of the time Golem spent
// creating their agents, which under load took 6 to 29 s each on a shared server; every other wait keeps its bound)
followLog()
const until = async (what, f, ms = 60_000, own) => {
  if (own !== undefined) return untilOwn(what, f, ms, own)
  for (const by = Date.now() + ms; ; await new Promise((r) => setTimeout(r, 250))) {
    const v = await f()
    if (v !== undefined) return v
    if (Date.now() > by) throw new Error(`${what}: not within ${ms / 1000} s`)
  }
}
/** A latch call's worker, once it holds its latch: the window timed from the worker's start, its `-callee` note, its
 *  first step (its creation is Golem's, and slow under load: 71 s once, 2026-12-17, so bounded by `WORKER_STARTS`), and
 *  from that start the latch within 60 s. */
const WORKER_STARTS = 180_000
const latched = async (note) => {
  const callee = await until("the worker started", () => noteOf(`${note}-callee`), WORKER_STARTS, noteOwn(`${note}-callee`))
  await until("the call held on its latch, from the worker's start", () => noteOf(`${note}-latch`), 60_000, noteOwn(`${note}-latch`))
  return callee
}
/** Whether Golem knows the agent `name` of `component`; one Golem has Failed fails at once (`notFailed`). */
const known = async (component, name) => {
  const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(name)}`, { headers: { authorization: `Bearer ${token}` } })
  const text = await r.text()
  if (r.status === 404) return false
  if (r.status === 200) { notFailed(name, text); return true }
  throw new Error(`Golem's REST API answered ${r.status} for ${name}`)
}
/** An `hbnote`'s text, or undefined while it is not set. A 503 NotStarted with `ran: false` (the note's agent not made
 *  within the router's bound, its creator slow under load: the designed answer, nothing run) is "not yet" too, so an
 *  `until` asks again within its own bound; any other refusal fails. */
const noteUrl = (name) => `${mainBase}/hbnote/${encodeURIComponent(`arg:{"name":${JSON.stringify(name)}}`)}/get`
/** A note's own agents: its request's router, and its `hbnote` actor (named by its key). */
const noteOwn = (name) => ownOf(noteUrl(name), new RegExp(`^ShemHbnote\\(.*${JSON.stringify(JSON.stringify(name)).slice(1, -1).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`))
const noteOf = async (name) => {
  const r = await routed(noteUrl(name), { method: "POST", signal: ownSignal(60_000, noteOwn(name)) })
  const text = await r.text()
  if (notStartedUnrun(r.status, text)) return undefined
  if (r.status !== 200) throw new Error(`hbnote get: ${r.status} ${text.slice(0, 200)}`)
  const v = JSON.parse(text)
  return v === "" ? undefined : v
}
const golem = (...args) => execFileSync("golem", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 })
/** The reaper's `probe`, its answer read out of the CLI's output (a JSON text, quoted). */
const probe = (actor, key, init) => {
  const out = golem("agent", "invoke", "-L", "ShemReaper()", "probe", actor, key, init).replace(/\\"/g, '"')
  const m = out.match(/\{"before":\{[^}]*\},"after":\{[^}]*\}\}/)
  if (m === null) throw new Error(`probe ${actor} ${key}: ${out.slice(-300)}`)
  return JSON.parse(m[0])
}

/** An agent's event stream (`golem agent stream`), kept as it comes: its logs, and Golem's own events, such as a
 *  start from a snapshot. A stream that connects late still hears the agent's recent events (Golem replays them to each
 *  new subscriber). */
const streamOf = (agent) => {
  let text = ""
  const p = execFile("golem", ["agent", "stream", "-L", agent], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  p.stdout.on("data", (d) => { text += d }); p.stderr.on("data", (d) => { text += d })
  return { text: () => text, stop: () => p.kill() }
}
/** The latch an agent noted under `name` released (`releasepromise`). */
const releaseLatch = async (name) => {
  const r = await routed(`${mainBase}/fn/releasepromise`, { method: "POST", body: JSON.stringify({ id: await noteOf(name) }), headers: { "content-type": "application/json" }, signal: ownSignal(60_000, ownOf(`${mainBase}/fn/releasepromise`)) })
  assert.equal(r.status, 200, `releasepromise ${name}: ${await r.text()}`)
}
/** A latch's promise completed through Golem's REST API, its id as its agent noted it (`noteOf`): no router call, so
 *  usable while a hold is live (`holding`). Golem 1.6.5's `POST …/workers/<agent>/complete`, as inbox-pool.mjs,
 *  worker-pool.mjs and soak.mjs complete theirs. */
const releaseDirect = async (name, id) => {
  const o = JSON.parse(id)
  const r = await fetch(`${api}/v1/components/${mainComponent}/workers/${encodeURIComponent(o.agent)}/complete`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ oplogIdx: Number(o.at), data: [] }), signal: AbortSignal.timeout(30_000) })
  assert.equal(r.status, 200, `the REST complete of ${name}: ${(await r.text()).slice(0, 300)}`)
}
/** DR-10's hold of a call's pool inbox: under the 10 s lease (`CALLER_LEASE`) of the other calls whose slots are in it,
 *  so that none of them is fenced by it (their lease is judged when the look queued behind it runs). */
const DR10_HOLD = 8_000
/** An agent's oplog entries from `from` on, every page read by its cursor (oplog-cursor.mjs, ticket 287: DR-10 read its
 *  pool inbox's pages by count and took a page cut by size for the last, so it could never reach the hold, though the
 *  server log shows the touch run 5 ms after the hold ended, f318c). */
const oplogFrom = (agent, from = 1) => oplogEntries(async (at) => {
  const r = await fetch(`${api}/v1/components/${mainComponent}/workers/${encodeURIComponent(agent)}/oplog?from=${at}&count=100`, { headers: { authorization: `Bearer ${token}` } })
  if (r.status !== 200) throw new Error(`the oplog of ${agent} from ${at}: ${r.status} ${(await r.text()).slice(0, 200)}`)
  return r.json()
}, from)
const startedOf = (entries) => entries.filter((e) => (e.entry ?? { type: e.entryType }).type === "AgentInvocationStarted")
/** Whether a pool inbox ran a `take` for the call after its last `hold` began (its oplog, the take's slot naming the
 *  call): the touch under way at the waiter's stop, run once the hold was over. `seen` says what the read found, for a
 *  failure to name: the entries read, the last hold's place among the invocations, and the takes after it. */
const takeAfterHold = async (agent, handle) => {
  const entries = await oplogFrom(agent), started = startedOf(entries)
  const hold = started.findLastIndex((e) => JSON.stringify(e.entry).includes('"hold"'))
  const takes = hold < 0 ? [] : started.slice(hold + 1).filter((e) => JSON.stringify(e.entry).includes('"take"'))
  const mine = takes.filter((e) => JSON.stringify(e.entry).includes(handle)).length
  return { ok: mine > 0, seen: `${entries.length} entries read, ${started.length} invocations, the last hold ${hold < 0 ? "not among them" : `invocation ${hold + 1}`}, ${takes.length} takes after it, ${mine} naming the call` }
}
/** The REST API's count of an agent's invocations waiting behind the one it runs. */
const pendingAt = async (agent) => {
  const r = await fetch(`${api}/v1/components/${mainComponent}/workers/${encodeURIComponent(agent)}`, { headers: { authorization: `Bearer ${token}` } })
  if (r.status !== 200) throw new Error(`the metadata of ${agent}: ${r.status} ${(await r.text()).slice(0, 200)}`)
  const j = await r.json()
  return Number(j.pendingInvocationCount ?? j.metadata?.pendingInvocationCount ?? 0)
}
/** An agent's status, from Golem's REST API. */
const statusOf = async (agent) => JSON.parse(await (await fetch(`${api}/v1/components/${mainComponent}/workers/${encodeURIComponent(agent)}`, { headers: { authorization: `Bearer ${token}` } })).text())
/** Resumes an agent the check interrupted, unless Golem has started it again meanwhile: an invocation that reaches an
 *  interrupted agent starts it (a waker's `~tick`, or a promise completed), and Golem then refuses a resume, the
 *  agent "not suspended, interrupted, idle, or retrying" (ticket 524: DR-5's sender, held on its send, was started
 *  by its waker's deliver 36 ms after the interrupt returned, and replaying when the resume came, 390 ms on). So a
 *  refusal is taken only with the agent then seen running, or idle once more; any other state fails the check. */
const resumeStopped = async (agent) => {
  try { golem("agent", "resume", "-L", agent); return "resumed" } catch (e) {
    const said = `${e.stderr ?? ""}${e.stdout ?? ""}${e.message}`
    if (!/is not suspended, interrupted, idle, or retrying/.test(said)) throw e
    const { status } = await statusOf(agent)
    if (status === "Running" || status === "Idle") return `started again by Golem (${status})`
    throw new Error(`${agent}: its resume refused, and its status then ${status}: ${said.slice(-300)}`)
  }
}
/** A running call's handle, from its pooled worker's claim slot, which holds it while it runs (decision 598: a worker
 *  is reused, so its id names no call). */
const handleOf = async (worker) => {
  const slot = await workerSlot(worker)
  if (slot?.call === undefined) throw new Error(`${worker}'s claim slot holds no call while its call runs: ${JSON.stringify(slot)}`)
  return slot.call.handle
}
/** A function call's pooled worker done with it: its claim slot no longer holds the call (decision 598: a pooled
 *  worker is never deleted, with deletion on or off; its slot freed is its release). */
// (judged by the worker's own progress, ticket 494 part c: the worker ends its call, and frees its slot, as it logs)
const slotFreed = (worker, handle) => until(`${worker}'s claim slot freed of ${handle}`, async () => (await workerSlot(worker))?.call?.handle !== handle ? true : undefined, 60_000, agentOwn(worker))

/** The call inboxes (`wk-…`) an agent's oplog shows it has reached, from its first entry that names `mark` on (a
 *  pooled worker runs other calls before this one, decision 598: `mark`, a string only this run's wire holds). (Golem's REST oplog of a running agent lags it,
 *  by thousands of entries, 2026-12-16, DR-10's runs p3i to p3m: what it does not show yet may have happened. A
 *  check polls it until what it looks for is there, and never reads its absence, or its last entry, as "nothing
 *  happened".) */
const inboxesReached = async (agent, mark) => {
  const out = new Set()
  let seen = false
  // (every page, by its cursor: a page is cut by size as well as count, so one shorter than its count is not the last)
  for (let from = 1; ;) {
    const r = await fetch(`${api}/v1/components/${mainComponent}/workers/${encodeURIComponent(agent)}/oplog?from=${from}&count=100`, { headers: { authorization: `Bearer ${token}` } })
    if (r.status !== 200) throw new Error(`the oplog of ${agent}: ${r.status} ${(await r.text()).slice(0, 200)}`)
    const j = await r.json()
    const entries = items(j.entries)
    for (const e of entries) {
      const text = JSON.stringify(e)
      seen ||= text.includes(mark)
      if (seen) for (const m of text.matchAll(/wk-[A-Za-z0-9_-]+/g)) out.add(m[0])
    }
    if (!j.next || entries.length === 0) return [...out]
    from = j.next.nextOplogIndex
  }
}

await check("DR-1 a call completed to an agent deleted since is not made again when its caller is replayed", async () => {
  const start = (run % 100_000) + 7
  const note = `dr1-${run}`, key = `arg:{"start":${start}}`
  const answered = routed(`${mainBase}/fn/replaycheck`, { method: "POST", body: JSON.stringify({ key, note }), headers: { "content-type": "application/json" }, signal: ownSignal(240_000, routeOwn(`${mainBase}/fn/replaycheck`)) })
    .then(async (r) => ({ status: r.status, text: await r.text() }), (e) => ({ status: 0, text: String(e) }))
  const promise = await until("the worker parked", () => noteOf(`${note}-promise`), 60_000, noteOwn(`${note}-promise`))
  const worker = await noteOf(note)
  // (the call inboxes its calls reached, each a slot of a pool inbox freed once its call ended, decision 591: a write
  // its replay made again to one would be refused there, as addressed to a slot's earlier call)
  // (Golem's REST oplog lags the agent: read until the parked run's calls are in it, bounded, said by name)
  const inboxes = await until(`a call inbox in ${worker}'s oplog after ${note}`, async () => { const h = await inboxesReached(worker, note); return h.length > 0 ? h : undefined }, 30_000)
  await until("its call inboxes' slots freed", async () => { for (const h of inboxes) if (await heldIn(h) !== undefined) return undefined; return true })
  golem("agent", "interrupt", "-L", worker)
  golem("agent", "resume", "-L", worker)
  const released = await routed(`${mainBase}/fn/releasepromise`, { method: "POST", body: JSON.stringify({ id: promise }), headers: { "content-type": "application/json" }, signal: ownSignal(60_000, routeOwn(`${mainBase}/fn/releasepromise`)) })
  assert.equal(released.status, 200, `releasepromise: ${await released.text()}`)
  const heard = await Promise.race([answered, new Promise((r) => setTimeout(() => r({ status: 0, text: "no answer within 60 s of its release" }), 60_000))])
  assert.equal(heard.status, 200, heard.text)
  assert.equal(JSON.parse(heard.text), `ok ${start + 1}`)
})

await check("DR-2 an agent's metadata, read by another agent, makes no agent, and an init's trigger has made its agent once it returns", async () => {
  assert.ok(otherGiven, `it needs the other component's id (the second argument, as test.sh passes it), and was given ${JSON.stringify(other ?? "")}`)
  const mine = probe("hrcounter", `create:dr2-${run}`, `{"start":1}`)
  assert.deepEqual(mine, { before: { _tag: "absent" }, after: { _tag: "present", revision: mine.after.revision } }, JSON.stringify(mine))
  const never = `create:dr2-never-${run}`
  assert.deepEqual(probe("hrcounter", never, ""), { before: { _tag: "absent" }, after: { _tag: "absent" } })
  assert.equal(await known(mainComponent, `ShemHrcounter(${JSON.stringify(never)})`), false, "the read made the agent")
  // (another component's actor type: an agent made by a call through the router, and one never made)
  const key = `arg:{"run":"dr2-${run}"}`
  const made = await fetch(`${http}/shem-other/otick/${encodeURIComponent(key)}/count`, { method: "POST", body: JSON.stringify({ to: 1 }), headers: { accept: "application/x-ndjson" }, signal: ownSignal(60_000, routeOwn(`${http}/shem-other/otick/${encodeURIComponent(key)}/count`)) })
  await made.text()
  assert.equal(made.status, 200, "otick count")
  const theirs = probe("otick", key, "")
  assert.equal(theirs.before._tag, "present", JSON.stringify(theirs))
  const otherNever = `arg:{"run":"dr2-never-${run}"}`
  assert.deepEqual(probe("otick", otherNever, ""), { before: { _tag: "absent" }, after: { _tag: "absent" } })
  assert.equal(await known(other, `ShemOtick(${JSON.stringify(otherNever)})`), false, "the read made the other component's agent")
})

await check("DR-3 no agent is made for an id never created, nor for a key spelled otherwise than its definition spells it", async () => {
  const caller = `${mainBase}/idcaller/${encodeURIComponent(`arg:{"run":${run}}`)}/call`
  const call = async (key) => {
    const r = await fetch(caller, { method: "POST", body: JSON.stringify({ key }), headers: { "content-type": "application/json" }, signal: ownSignal(90_000, routeOwn(caller)) })
    const text = await r.text()
    assert.equal(r.status, 200, `idcaller ${key}: ${r.status} ${text}`)
    return JSON.parse(text)
  }
  const never = `create:never-dr3-${run}`
  assert.equal(await call(never), "interrupted", "a call of an id never created")
  // (at once: no agent was made, so none waits to be deleted)
  assert.equal(await known(mainComponent, `ShemHrcounter(${JSON.stringify(never)})`), false, "an agent was made for the id never created")
  const start = run % 100_000
  const misspelled = `arg:{ "start": ${start} }`
  assert.equal(await call(misspelled), `ok ${start + 1}`, "a call of a key spelled otherwise reaches its actor")
  assert.equal(await known(mainComponent, `ShemHrcounter(${JSON.stringify(misspelled)})`), false, "an agent was made for the key as misspelled")
  assert.equal(await known(mainComponent, `ShemHrcounter(${JSON.stringify(`arg:{"start":${start}}`)})`), true, "the actor's own agent")
  // (an agent's exists, through the router: no agent made either)
  const asked = `create:never-dr3x-${run}`
  const r = await routed(`${mainBase}/hrcounter/${encodeURIComponent(asked)}/next`, { method: "POST", signal: ownSignal(60_000, routeOwn(`${mainBase}/hrcounter/${encodeURIComponent(asked)}/next`)) })
  await r.text()
  assert.equal(r.status, 404, "the router's call of an id never created")
  assert.equal(await known(mainComponent, `ShemHrcounter(${JSON.stringify(asked)})`), false, "an agent was made by the router's exists")
})

await check("DR-4 a wire to an agent not there goes through no relay", async () => {
  const key = `arg:{"run":${run + 1}}`
  const r = await routed(`${mainBase}/idcaller/${encodeURIComponent(key)}/call`, { method: "POST", body: JSON.stringify({ key: `create:never-dr4-${run}` }), headers: { "content-type": "application/json" }, signal: ownSignal(90_000, routeOwn(`${mainBase}/idcaller/${encodeURIComponent(key)}/call`)) })
  const text = await r.text()
  assert.equal(r.status, 200, `idcaller: ${r.status} ${text}`)
  assert.equal(JSON.parse(text), "interrupted", "a call of an id never created")
  const oplog = execFileSync("golem", ["agent", "oplog", "-L", `ShemIdcaller(${JSON.stringify(key)})`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000, maxBuffer: 256 * 1024 * 1024 })
  assert.doesNotMatch(oplog, /ShemReaper|method_name: "forward"/, "the sender called its component's reaper")
})

await check("DR-5 a send its agent's presence cache answered is replayed from a snapshot as it ran", async () => {
  const warm = `create:dr5-${run}`
  assert.equal(probe("hrcounter", warm, `{"start":1}`).after._tag, "present", "the warm target made")
  const key = `arg:{"run":${run + 2}}`, agent = `ShemIdcaller(${JSON.stringify(key)})`
  // (a first call: its agent reads the target's metadata and keeps it, present, in its state)
  const first = await routed(`${mainBase}/idcaller/${encodeURIComponent(key)}/call`, { method: "POST", body: JSON.stringify({ key: warm }), headers: { "content-type": "application/json" }, signal: ownSignal(90_000, routeOwn(`${mainBase}/idcaller/${encodeURIComponent(key)}/call`)) })
  // (the CLI's oplog: the second send's metadata read, after which its sender is held)
  const oplog = () => execFileSync("golem", ["agent", "oplog", "-L", agent], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000, maxBuffer: 256 * 1024 * 1024 })
  assert.equal(JSON.parse(await first.text()), "ok 2", "the warm-up call")
  const warmReads = oplog().split(/\n#\d+:/).filter((e) => e.includes("get_agent_metadata") && e.includes(`ShemHrcounter(\\"${warm}\\")`)).length
  // (then, in one turn, a send its cache answers and one to a key it finds absent and is held on, the agent stopped
  // while it is held)
  const other = `create:x-shem-test-send-hold-30000-dr5-${run}`
  const answered = new Promise((resolve) => execFile("golem", ["agent", "invoke", "-L", `ShemCall("dr5-${run}")`, "invoke", "idcaller", key, "pair", JSON.stringify({ key: warm, other })],
    { encoding: "utf8", timeout: 240_000 }, (e, out, err) => resolve({ ok: !e, text: `${out}${err}`.replace(/\\"/g, '"') })))
  const held = await until("the pair's second send held", async () => { const o = oplog(); return o.split(/\n#\d+:/).some((e) => e.includes("get_agent_metadata") && e.includes(other)) ? o : undefined }, 25_000)
  // (the warm target's metadata read by the warm-up's turn only, however many reads that turn makes (its `targetOf`;
  // from 67dc3117 to decision 509, `reach`'s `hosted` too): the pair's send to it was answered by the cache, so the pair's turn adds
  // none. Before, the check asked for one read in all, and failed on the warm-up's second: ticket 32's gap 5)
  const reads = held.split(/\n#\d+:/).filter((e) => e.includes("get_agent_metadata") && e.includes(`ShemHrcounter(\\"${warm}\\")`)).length
  assert.ok(warmReads >= 1, `the warm-up read the warm target's metadata ${warmReads} times, not at least once`)
  assert.equal(reads, warmReads, "the warm target's metadata reads before the stop, beyond the warm-up's")
  // (the agent's event stream, which reports each start from a snapshot: "loaded snapshot from oplog index <n>", or
  // "failed to load snapshot …" when the replay after it diverged and Golem fell back to an earlier baseline)
  let events = ""
  const stream = execFile("golem", ["agent", "stream", "-L", agent, "--logs-only"], { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  stream.stdout.on("data", (d) => { events += d }); stream.stderr.on("data", (d) => { events += d })
  // (a stream that connects only after the recovery still hears it: Golem replays an agent's recent events to each new
  // subscriber, `WorkerEventServiceDefault`'s history)
  golem("agent", "interrupt", "-L", agent)
  await resumeStopped(agent)
  const heard = await answered
  assert.ok(heard.ok, `the pair: ${heard.text.slice(-400)}`)
  assert.match(heard.text, /"_tag":"Success","value":"ok 3 interrupted"/)
  await until("the stream's report of the recovery", () => /loaded snapshot from oplog index \d+/.test(events) ? true : undefined, 30_000)
    .catch((e) => { stream.kill(); throw new Error(`${e.message}; it said: ${events.slice(-600)}`) })
  stream.kill()
  // (recovered from a snapshot the warm-up's turn wrote, its replay agreeing with the oplog: a cache Golem's snapshot
  // does not hold would read the warm target's metadata again in the replayed turn, the replay would diverge, and
  // Golem would reject the snapshot and replay from an earlier baseline, which hides it from every other outcome)
  assert.doesNotMatch(events, /failed to load snapshot/, `the replay from a snapshot diverged: ${events.slice(-600)}`)
  assert.match(events, /loaded snapshot from oplog index \d+/, `not recovered from a snapshot: ${events.slice(-600)}`)
  const r = await fetch(`${api}/v1/components/${mainComponent}/workers/${encodeURIComponent(agent)}`, { headers: { authorization: `Bearer ${token}` } })
  const meta = await r.text()
  assert.ok(!/"status":"Failed"/.test(meta), `the agent failed: ${meta.slice(0, 300)}`)
})

/** Whether an agent's oplog has an invocation of `fn` started, at or after `since` (its index; the whole oplog by
 *  default). */
// (`about`: only an invocation whose entry names it, a call's slot of a pool inbox shared with other calls)
const invoked = async (agent, fn, about, since = 1) =>
  startedOf(await oplogFrom(agent, since)).some((e) => JSON.stringify(e.entry).includes(`"${fn}"`) && (about === undefined || JSON.stringify(e.entry).includes(about)))
/** A call's input slot, found in its pool inbox while the call is held on its latch, and that inbox's last oplog index
 *  then (`since`): the slot's close and release, which only the call's end brings, come after it, so they are looked
 *  for from there. A pool inbox is shared, and its history is all its calls' (ticket 111's verdict: pool-3-1's oplog was
 *  15,145 entries and 84 MB when DR-6 looked, IB-G1's 1 MB echoes 60 MB of it; read from entry 1 on each look, twice,
 *  it was not read once within 60 s; ticket 280). */
const inputSlot = async (handle) => {
  const pool = await until(`the call's input slot in:${handle} in a pool inbox (probed in its order)`, async () => await heldIn(`in:${handle}`))
  const since = Number((await statusOf(pool)).lastOplogIndex)
  if (!Number.isInteger(since) || since < 1) throw new Error(`${pool}'s metadata names no last oplog index: ${since}`)
  return { pool, since }
}
// (The closing gates' waits, term by term, each from what it waits on (measured: ticket 111's verdict, 2026-12-27,
// pool-3-1's oplog: in:5d22e508 claimed at 20:38:50.324, its inClose started at 51.969, its inRelease started at
// 51.978 and finished at 51.979).
// `CLOSE_BY`, from the call's answer heard to the slot's close and release both seen: two invocations of the pool
// inbox, the worker's `inClose` (a trigger at its run's end) and the starter's `inRelease` (a trigger once it has
// handled the end). Each is its own invocation, and either may wait up to `FIRST_START` (src/shem-golem.ts) for
// Golem to start it: nothing makes one of them start warm (the pool inbox serves other calls between them), so two.
// The work around them measured, both within 1.7 s of the slot's claim, which comes before the answer: three times
// that, as the file's other bounds. Each look reads from `since`, a few pages.
// `FREED_BY`, from both seen to the slot read as freed: the slot is freed inside the second of them (its gate), so
// what is left is that invocation's own finish (1 ms measured: three times that) and the read, `held`, itself an
// invocation of the pool inbox, which may wait up to `FIRST_START` to start)
const FIRST_START = 60_000, CLOSE_MEASURED = 1_700, FREED_MEASURED = 1
const CLOSE_BY = 2 * FIRST_START + 3 * CLOSE_MEASURED, FREED_BY = FIRST_START + 3 * FREED_MEASURED
/** A function call's worker (its agent id) and input slot (in `pool`, its pool inbox, found while the call ran,
 *  decision 591; `handle`, the call's, read from the worker's claim slot then) reached their closing gates: the slot has
 *  its worker's `inClose` and its starter's `inRelease` (each its gate's half), and is freed; neither the worker nor the
 *  pool inbox Failed; then the worker's claim slot freed of the call (decision 598: pooled, never deleted). The close
 *  and release are looked for from `since`, the pool inbox's last oplog index when the slot was found (`inputSlot`). Mutants: `worker-no-holder`, `input-unreleased` (no release:
 *  the slot's gate never reached). */
const closingGates = async (worker, handle, { pool, since }) => {
  const input = `in:${handle}`
  await until(`${input}'s close and release in ${pool}`, async () => (await invoked(pool, "inClose", input, since)) && (await invoked(pool, "inRelease", input, since)) ? true : undefined, CLOSE_BY)
  await until(`${input}'s slot freed`, async () => (await heldAt(pool, input)) === null ? true : undefined, FREED_BY)
  for (const a of [worker, pool]) if (await known(mainComponent, a)) assert.ok(!/"status":"Failed"/.test(JSON.stringify(await statusOf(a))), `${a} failed`)
  await slotFreed(worker, handle)
}

await check("DR-6 a function call's worker and input slot reach their closing gates", async () => {
  // (an actor's call, of `fnlatchin`, a function that receives: only such a call has an input slot, ticket 32's A.4,
  // which its worker claims for an actor's call and says with its promise (decision 591, F2); server mutant
  // `actor-release-dropped`, scripts/receipt-retention-mutants.mjs, the actor's release dropped, is caught here. The run
  // is sent by its component's sender, `sentBy`, its holder (decision 499); the worker, at the end of its run, closes
  // its input slot (`inClose`); the slot has that and the actor's `inRelease`, sent once the actor has handled the end,
  // and is freed then (its gate). Mutants: `worker-no-holder` (the actor's run wire without its `holder`) and
  // `input-unreleased` (the actor's release not sent: the slot's gate never reached))
  const note = `dr6-${run}`, key = `arg:{"run":${run + 3}}`
  const actor = `ShemIdcaller(${JSON.stringify(key)})`
  const answered = routed(`${mainBase}/idcaller/${encodeURIComponent(key)}/fn`, { method: "POST", body: JSON.stringify({ note }), headers: { "content-type": "application/json" }, signal: ownSignal(120_000, routeOwn(`${mainBase}/idcaller/${encodeURIComponent(key)}/fn`)) })
    .then(async (r) => ({ status: r.status, text: await r.text() }), (e) => ({ status: 0, text: String(e) }))
  const worker = await latched(note)
  // (its input slot, claimed by the worker for the actor's call and held while it runs)
  const handle = await handleOf(worker)
  const slot = await inputSlot(handle)
  await releaseLatch(`${note}-latch`)
  const heard = await answered
  assert.equal(heard.status, 200, heard.text)
  assert.equal(JSON.parse(heard.text), "ok done")
  await closingGates(worker, handle, slot)
  const meta = await (await fetch(`${api}/v1/components/${mainComponent}/workers/${encodeURIComponent(actor)}`, { headers: { authorization: `Bearer ${token}` } })).text()
  assert.ok(!/"status":"Failed"/.test(meta), `the actor failed: ${meta.slice(0, 300)}`)
})

await check("DR-7 a starter's release waits for its calls to the input slot still under way, from any fiber", async () => {
  // (a function's worker (`fnowner`) that started a call (`fnlatchin`) sends it an element from its port's sending
  // fiber, by an awaited call (traced, `x-shem-test-await-owned`) that the call's input slot's pool inbox, held (its
  // `hold`, `DR10_HOLD`: a pool inbox serves other calls, whose leases a longer hold would end), keeps under way; the
  // call then ends, and its port, on another fiber, releases the input slot. The release must wait for the send: it
  // says so, traced ("the release of … waits"), within the hold, timed; then both reach their closing gates (the
  // worker deleted with deletion on, else that tail skipped; the slot freed). The wait is the closing gate's ordering
  // (src/owned-gate.ts, its model check scripts/owned-gate-check.mjs): the release, a trigger, is queued after every
  // owned call of the starter's, so the slot's gate never fires with one still to come.
  // Mutant: `release-unsettled` (no `settled` in `releaseInput`) sends the release at once, and never says it waits.
  // While the hold is live the check makes no router call (`routed` refuses one by name): its latches are released
  // through Golem's REST API (`releaseDirect`), their ids read before the hold. Mutant `router-in-hold`, the go latch
  // released through the router during the hold, as before the landing's fix, is refused so)
  // (a call whose reply inbox and input slot are in two pool inboxes, decision 712: shared, the callee's end queues
  // behind the hold and the owner's send, and the release waits for nothing, so the case is not made. Chosen before
  // the hold, `DR7_STARTS` at most, by scripts/call-judges.mjs's apartCall, with its offline cases; one that shares is
  // ended, both latches released through the router, no hold live, and its answer heard)
  const DR7_STARTS = 4
  const start = async (k) => {
    const note = `dr7-${run}-${k}`
    const answered = routed(`${mainBase}/fn/fnowner`, { method: "POST", body: JSON.stringify({ note, interrupt: false }), headers: { "content-type": "application/json" }, signal: ownSignal(180_000, routeOwn(`${mainBase}/fn/fnowner`)) })
      .then(async (r) => ({ status: r.status, text: await r.text() }), (e) => ({ status: 0, text: String(e) }))
    await until("the owned call held on its latch", () => noteOf(`${note}-in-latch`), 60_000, noteOwn(`${note}-in-latch`))
    await until("the owner waiting to send", () => noteOf(`${note}-go`), 60_000, noteOwn(`${note}-go`))
    const owner = await noteOf(note), callee = await noteOf(`${note}-in-callee`)
    const handle = await handleOf(callee)
    // (each slot where it is held, probed in its order: a full pool inbox sends a claim on to the next)
    const reply = await until(`the call's reply inbox ${handle} in a pool inbox (probed in its order)`, async () => await heldIn(handle))
    const slot = await inputSlot(handle), input = slot.pool
    return { note, answered, owner, callee, handle, reply, input, slot }
  }
  const drop = async (c) => {
    await releaseLatch(`${c.note}-go`)
    await releaseLatch(`${c.note}-in-latch`)
    const heard = await c.answered
    assert.equal(heard.status, 200, `the call skipped as sharing ${c.input}: ${heard.text}`)
    await closingGates(c.callee, c.handle, c.slot)
  }
  const { call: { note, answered, owner, callee, handle, reply, input, slot }, skipped } = await apartCall(start, drop, DR7_STARTS)
  console.log(`# DR-7: ${skipped} call(s) skipped, each with its reply inbox and input slot in one pool inbox; ${handle}'s in ${reply} and ${input}`)
  assert.notEqual(reply, input, `the case cannot be made: the call's reply inbox and input slot are both in ${input}`)
  // (both latches' ids read now, through the router: none of its calls may be made while the hold is live, `routed`)
  const goId = await noteOf(`${note}-go`), latchId = await noteOf(`${note}-in-latch`)
  // (its input slot's pool inbox, shared with other calls: held under their lease, `DR10_HOLD`, and the release must
  // say it waits within the hold; the pending counts may include other calls', so the release's line is the proof)
  const held = Date.now()
  breaches.length = 0
  holding = input
  execFileSync("golem", ["agent", "invoke", "-L", "--no-stream", "--trigger", input, "hold", String(DR10_HOLD)], { stdio: "ignore", timeout: 60_000 })
  // (the hold running, and then the send queued behind it, with the callee's own read: two waiting)
  await until("the input slot's pool inbox held", async () => (await pendingAt(input)) >= 1 ? true : undefined, DR10_HOLD)
  const events = streamOf(owner), pendings = []
  try {
    await releaseDirect(`${note}-go`, goId)
    // (the pending count is the pool inbox's, other calls' included, so it is a timing hint only; the release's line,
    // by this call's handle, is the proof; the counts seen are said with a failure)
    await until("the owner's send under way, behind the hold", async () => { const n = await pendingAt(input); pendings.push(n); return n >= 2 ? true : undefined }, DR10_HOLD)
    await releaseDirect(`${note}-in-latch`, latchId)
    // (this call's input slot's release, by its handle: the owner is a pooled worker, and its stream replays earlier
    // runs' lines, so a line of any `in:wf-` slot proves nothing, decision 598; scripts/call-judges.mjs's releaseLineOf)
    const said = await until("the owner's release saying it waits for its send", () => releaseLineOf(events.text(), handle).line)
      .catch((e) => { throw new Error(`${e.message}: looked for "${releaseLineOf("", handle).looked}" on ${owner}'s stream (input slot ${input}, pending ${pendings.join(", ")}); its release lines: ${releaseLineOf(events.text(), handle).seen.join(" | ").slice(0, 600) || "none"}`) })
    console.log(`# DR-7: ${said.slice(0, 200)}`)
    assert.ok(Date.now() - held < DR10_HOLD + 5_000, `the case was not made: the release said it waits ${Date.now() - held} ms after the hold began, its ${DR10_HOLD} ms over`)
  } finally { events.stop(); holding = undefined }
  assert.deepEqual(breaches, [], "router calls while the hold was live")
  const heard = await answered
  assert.equal(heard.status, 200, heard.text)
  assert.equal(JSON.parse(heard.text), "done")
  await closingGates(callee, handle, slot)
  const meta = await (await fetch(`${api}/v1/components/${mainComponent}/workers/${encodeURIComponent(owner)}`, { headers: { authorization: `Bearer ${token}` } })).text()
  assert.ok(!/"status":"Failed"/.test(meta), `the owner failed: ${meta.slice(0, 300)}`)
})

await check("DR-8 a call its owner interrupts deletes its agents only once its run has ended, and its owner waits for that end, its input slot held past a mid-call bound and said", async () => {
  // (`fnowner` interrupts its call of `fnlatchin`, which holds its latch uninterruptibly, so that it ends only once
  // the check releases it; the owner says, traced, that it "waits for the end of its interrupted call" before it
  // releases the input agent, and the callee is there while it runs (its run is its closing invocation); then both
  // reach their closing gates (deleted there, with deletion on). Held past the mid-call bound, the owner keeps the
  // call's input slot and says so in ticket 425's words, "its input slot stays held" (`slot-released-past-bound`, the
  // release at `FIRST_START` put back, says instead that it releases it). Mutant: `release-on-cancel` (the port's wait for the interrupted
  // end left out) never says it waits)
  const note = `dr8-${run}`
  const answered = routed(`${mainBase}/fn/fnowner`, { method: "POST", body: JSON.stringify({ note, interrupt: true }), headers: { "content-type": "application/json" }, signal: ownSignal(180_000, ownOf(`${mainBase}/fn/fnowner`)) })
    .then(async (r) => ({ status: r.status, text: await r.text() }), (e) => ({ status: 0, text: String(e) }))
  await until("the owned call held on its latch", () => noteOf(`${note}-in-latch`), 60_000, noteOwn(`${note}-in-latch`))
  await until("the owner waiting to interrupt it", () => noteOf(`${note}-go`), 60_000, noteOwn(`${note}-go`))
  const owner = await noteOf(note), callee = await noteOf(`${note}-in-callee`)
  const handle = await handleOf(callee)
  const slot = await inputSlot(handle)
  const events = streamOf(owner)
  try {
    await releaseLatch(`${note}-go`)
    // (this call's line, by its handle: the owner is a pooled worker, its stream replays earlier runs' lines)
    await until("the owner, its call interrupted, saying it waits for the end", () => events.text().includes(`waits for the end of its interrupted call ${handle}`) ? true : undefined)
      .catch((e) => { throw new Error(`${e.message}: looked for "waits for the end of its interrupted call ${handle}" on ${owner}'s stream; its lines naming an interrupted call: ${events.text().split("\n").filter((l) => l.includes("interrupted call")).join(" | ").slice(0, 600) || "none"}`) })
    assert.equal((await workerSlot(callee))?.call?.handle, handle, "the callee's claim slot freed while it ran")
    // (ticket 425: past the mid-call bound, 68 s, the owner still waits, the input slot held, and says so at its first
    // 5 s step past the bound; the bound for seeing that line: the bound, a step, and the 60 s \`until\` gives a line)
    const words = new RegExp(`shem: function fnlatchin's call ${handle}, asked to stop \\d+ s ago, has not ended \\(still running, or its end lost\\): its input slot stays held`)
    await until("the owner, past the mid-call bound, saying the call has not ended and its input slot stays held", () => words.test(events.text()) ? true : undefined, MID_CALL_BOUND + 5_000 + 60_000)
      .catch((e) => { throw new Error(`${e.message}: its lines naming the call: ${events.text().split("\n").filter((l) => l.includes(handle)).slice(-4).join(" | ").slice(0, 600)}`) })
    assert.equal((await workerSlot(callee))?.call?.handle, handle, "the callee's claim slot freed while it ran, past the mid-call bound")
    assert.equal((await inputSlot(handle)).pool, slot.pool, "the call's input slot released while it ran, past the mid-call bound")
    await releaseLatch(`${note}-in-latch`)
  } finally { events.stop() }
  // (the owner was silent past the mid-call bound while it waited: its own caller, the router, may have taken it as
  // lost by then (decision 719, "gave no sign of life"), or heard its interrupted end; either is lawful, ticket 425)
  const heard = await answered
  assert.ok(heard.status === 200 ? JSON.parse(heard.text) === "interrupted" : /no sign of life|past the mid-call bound/.test(heard.text), `the owner's call: ${heard.status} ${heard.text.slice(0, 300)}`)
  await closingGates(callee, handle, slot)
})

/** The agents whose deletion waits for a holder's last word, as the main component's log "held-back" counts them
 *  (`/~held`: a call's inbox from its `selfDelete`, once its reader and its writer have released it). */
const held = async () => {
  const r = await routed(`${mainBase}/~held`, { method: "POST", signal: ownSignal(60_000, ownOf(`${mainBase}/~held`)) })
  const text = await r.text()
  assert.equal(r.status, 200, `~held: ${text.slice(0, 200)}`)
  return JSON.parse(text).held
}
/** How long after its caller goes away a call's writer has surely heard its reader end: Golem interrupts the router at
 *  its HTTP session's cleanup timeout (2 s), and the writer reads the reader's agent every `ROUTER_SWEEP` (0.5 s);
 *  given 4 s more for the load of a full suite. */
const READER_ENDED = 2_000 + 500 + 4_000

await check("DR-9 a caller's inbox whose reader has gone is not released until its writer has finished writing to it", async () => {
  // (Invariant Q, the writer watches: a router's call of `fnlatch`, which holds its latch uninterruptibly; the caller
  // goes away, so Golem ends the router, and the worker's watch, reading the router's agent, interrupts the run, which
  // goes on until its latch is released. Until then the call's slot of its pool inbox (decision 591) must stay held,
  // neither let go by its writer nor freed; once released, the worker lets it go with `gone`, and it is freed,
  // "freed by <handle>'s reader and writer", with deletion on or off. The `letgo-on-reader-end` mutant, the worker's
  // watch letting the inbox go as soon as it finds the reader ended, its run still writing, has the slot freed while
  // the latch holds)
  const note = `dr9-${run}`
  const gone = new AbortController()
  const asked = routed(`${mainBase}/fn/fnlatch`, { method: "POST", body: JSON.stringify({ note }), headers: { "content-type": "application/json" }, signal: gone.signal }).catch(() => undefined)
  const callee = await latched(note)
  const call = await handleOf(callee)
  const inbox = await until(`the call's slot ${call} in a pool inbox (probed in its order)`, async () => await heldIn(call))
  const events = streamOf(inbox)
  const mine = () => events.text().split("\n").filter((l) => l.includes(call)).join("\n")
  try {
    gone.abort()
    await asked
    await new Promise((r) => setTimeout(r, READER_ENDED))
    assert.ok(!/is let go by its writer|is freed by/.test(mine()), `the slot was released with its writer still running: ${mine().slice(-1500)}`)
    assert.notEqual(await heldAt(inbox, call), null, "the call's slot is freed, its writer still running")
    await releaseLatch(`${note}-latch`)
    await until("the slot, let go by its writer, its reader gone", () => /is let go by its writer, its reader gone/.test(mine()) ? true : undefined)
    await until("the slot, freed", () => new RegExp(`is freed by ${call}'s reader and writer`).test(mine()) ? true : undefined)
    // (the run, interrupted by the worker's watch on its gone reader, ends once its latch is released, and frees its
    // claim slot: a pooled worker is never deleted, decision 598)
    await slotFreed(callee, call)
    assert.ok(!/"status":"Failed"/.test(JSON.stringify(await statusOf(callee))), "the worker failed")
  } finally { events.stop() }
  assert.ok(await known(mainComponent, inbox), `${inbox} is gone: a pool inbox is never deleted`)
})

/** The bound within which a reader hears its call is over once it runs again (Invariant R, reader ownership): its next
 *  take, at most `CALLER_RENEW` (1 s, shem/internal/bounds.ts) after its last, answers `gone`; plus Golem's replay of
 *  the reader and the answer's way back, measured at 485 ms (DR-10, after a resume) and 676 ms (DR-11, now gone, after a
 *  deletion) on a quiet machine, 2026-12-16, allowed 4 s under a full suite's load (research/shem-golem-deletion-
 *  safety.md, "Reader ownership"). Judged by progress (ticket 566, decision 1089): from the last record of the waiter,
 *  its call's pool inbox or the call's router, as under a full suite's load the waiter's replay took 14 s, logging all
 *  along. */
const READER_HEARS = 1_000 + 4_000
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

await check("DR-10 a worker stopped with a read of its call's inbox under way, the call fenced and its time up meanwhile, hears interruption", async () => {
  // (a caller in an agent reads its call's inbox by calls of its own, its reader (Invariant R, reader ownership):
  // `fnwaiter` calls `hangs.hang`, which never ends of itself, and touches its inbox every second; the inbox held (its
  // `hold`, 30 s), a touch is under way behind it when the worker is interrupted. Its lease then lapses, so the call is
  // fenced (by that touch, run after the hold, or by the writer's look at the lease, `lease`), and the hangs actor,
  // its writer, hearing the fence, interrupts it; then the fenced call's time is up (the traced `timeUp`), and the
  // writer still does not let the inbox go: its reader, a worker, is durable and may resume. The worker, resumed, has
  // Golem make the touch under way again, which must find the inbox and hear its call interrupted, within
  // `READER_HEARS`, never fail; then it closes the inbox, the writer lets it go (its reader closed, not gone), and the
  // inbox closes and deletes itself after both holders' last word. The `durable-gone-at-deadline` mutant, the writer
  // letting a worker reader's inbox go with `gone` at the fenced deadline, has the inbox's closing invocation wait for
  // the stopped worker's last word while the touch made again queues behind it: the worker does not hear within
  // `READER_HEARS`)
  const note = `dr10-${run}`, hangs = (run % 100_000) + 1000
  let early
  // (a 503 NotStarted with `ran: false`, its worker not made within the router's bound under load, is "not yet": the
  // call is sent again, within `CALL_STARTS`; nothing of it ran)
  const CALL_STARTS = 120_000
  const answered = (async () => {
    for (const by = Date.now() + CALL_STARTS; ;) {
      const a = await routed(`${mainBase}/fn/fnwaiter`, { method: "POST", body: JSON.stringify({ note, run: hangs }), headers: { "content-type": "application/json" }, signal: ownSignal(300_000, routeOwn(`${mainBase}/fn/fnwaiter`)) })
        .then(async (r) => ({ status: r.status, text: await r.text(), at: Date.now() }), (e) => ({ status: 0, text: String(e), at: Date.now() }))
      if (!notStartedUnrun(a.status, a.text) || Date.now() > by) return a
      console.log(`# DR-10: the call not started (503 NotStarted, ran false): sent again`)
      await new Promise((r) => setTimeout(r, 1_000))
    }
  })()
  answered.then((a) => { early ??= a })
  let events = { text: () => "", stop: () => undefined }
  try {
    await until("the waiter", () => noteOf(note), CALL_STARTS, noteOwn(note))
    const waiter = await noteOf(note)
    // (its second call's: the first is its note's, `hbnote.set`)
    const handle = await until("the waiter's call inbox", async () => { const h = await inboxesReached(waiter, note); return h.length >= 2 ? h[1] : undefined })
    // (its inbox, a slot of a pool inbox, decision 591: the pool inbox is shared with other calls, so it is held under
    // their lease, `DR10_HOLD`, and only this call's lines and entries are read)
    const inbox = await until(`the call's slot ${handle} in a pool inbox (probed in its order)`, async () => await heldIn(handle))
    events = streamOf(inbox)
    const mine = () => events.text().split("\n").filter((l) => l.includes(handle)).join("\n")
    const held = Date.now()
    breaches.length = 0
    holding = inbox
    execFileSync("golem", ["agent", "invoke", "-L", "--no-stream", "--trigger", inbox, "hold", String(DR10_HOLD)], { stdio: "ignore", timeout: 60_000 })
    // (the hold running and invocations queued behind it: the waiter's touch, every second, and the writer's look at
    // the lease, every 1.5 s; that a touch was among them, the inbox's events show once the hold ends, the waiter
    // stopped meanwhile, so that no other take can come)
    await until("an invocation under way, behind the hold", async () => (await pendingAt(inbox)) >= 1 ? true : undefined, DR10_HOLD)
    await new Promise((r) => setTimeout(r, 1_500))
    golem("agent", "interrupt", "-L", waiter)
    // (the case: the waiter stopped while the hold runs, its touch queued behind it)
    assert.ok(Date.now() - held < DR10_HOLD, `the case was not made: the waiter was stopped ${Date.now() - held} ms after the hold began, past its ${DR10_HOLD} ms`)
    await until("the hold over", () => events.text().includes("FINISHED hold") ? true : undefined, 60_000)
    holding = undefined
    assert.deepEqual(breaches, [], "router calls while the hold was live")
    // (what the last read found said on a failure: a read that never reached the hold is told from a touch not run)
    let look
    try {
      await until("the touch under way at the stop, run after the hold", async () => (look = await takeAfterHold(inbox, handle)).ok ? true : undefined, 30_000)
    } catch (e) { throw new Error(`${e.message}; its oplog's last read: ${look?.seen ?? "none"}`) }
    // (the call fenced and interrupted by its writer: the hangs actor has no call open)
    const hangsUrl = `${mainBase}/hangs/${encodeURIComponent(`arg:{"run":${hangs}}`)}/open`
    const hangsOpen = () => routed(hangsUrl, { method: "POST", signal: ownSignal(60_000, ownOf(hangsUrl)) }).then((r) => r.text()).then(Number, () => -1)
    await until("the call fenced, and interrupted by the hangs actor", async () => (await hangsOpen()) === 0 ? true : undefined, 120_000, ownOf(hangsUrl))
    assert.ok(!/is let go by its writer/.test(mine()), "the writer let the inbox go before the fenced call's time was up")
    execFileSync("golem", ["agent", "invoke", "-L", "--no-stream", "--trigger", inbox, "timeUp", JSON.stringify(handle)], { stdio: "ignore", timeout: 60_000 })
    // (the writer's looks at the lease, within `LEASE_EVERY` looks of `ROUTER_SWEEP`, find its time up, and let go
    // nothing: the reader is durable)
    await new Promise((r) => setTimeout(r, 5_000))
    assert.ok(!/is let go by its writer/.test(mine()), "the writer let the inbox go at the fenced deadline, its reader stopped")
    assert.notEqual(await heldAt(inbox, handle), null, "the call's slot is freed, its reader stopped")
    // (one stopped while it awaits a promise is started again by Golem at the promise's completion, so it may be
    // running already: it is resumed only if it is still stopped)
    const before = await resumeStopped(waiter)
    const resumed = Date.now()
    // (the waiter's answer, from its resume: judged by its own progress, the waiter's, its inbox's and its call's
    // router's records, ticket 566)
    const hears = { uris: routeOwn(`${mainBase}/fn/fnwaiter`).uris, agents: new RegExp(`^(?:${escapeRe(waiter)}|${escapeRe(inbox)})$`) }
    const heard = await answerOwn(answered, READER_HEARS, hears)
    if (heard.status !== 200) {
      const m = await statusOf(waiter)
      const later = await answered
      // (Golem's REST oplog of a running agent lags it, by thousands of entries, 2026-12-16: never read as "nothing happened")
      assert.fail(`${heard.text} (it answered ${later.status} ${later.text.slice(0, 100)} ${later.at - resumed} ms after the resume); the waiter, ${before} before it: status ${m.status} pending ${m.pendingInvocationCount} retries ${m.retryCount} error ${JSON.stringify(m.lastError ?? null)}`)
    }
    console.log(`# DR-10: the waiter answered ${heard.at - resumed} ms after the resume (${before} before it)`)
    assert.ok(!/"status":"Failed"/.test(JSON.stringify(await statusOf(waiter))), "the waiter failed")
    assert.equal(JSON.parse(heard.text), "interrupted")
    await until("the inbox, let go by its reader", () => /is let go by its reader/.test(mine()) ? true : undefined)
    // (freed, with deletion on or off: a slot is freed by its two holders' last words, decision 591)
    await until("the inbox, let go by its writer, its reader closed", () => /is let go by its writer(?!, its reader gone)/.test(mine()) ? true : undefined, 30_000)
    await until("the slot, freed", () => new RegExp(`is freed by ${handle}'s reader and writer`).test(mine()) ? true : undefined, 30_000)
    assert.equal(await heldAt(inbox, handle), null, "the call's slot is still held")
  } catch (e) { throw new Error(`${e.message}${early ? `; the waiter answered ${early.status} ${early.text.slice(0, 300)}` : ""}; the call's lines in its pool inbox's events: ${(events.text().split("\n").filter((l) => l.includes("FINISHED hold") || l.includes(String(early?.text ?? "\u0000")) ).length, "")}${events.text().slice(-1500)}`) }
  finally { events.stop() }
})

// (DR-11, an inbox deleted by hand under its reader, is gone with decision 591: a call's inbox is a slot of a pool
// inbox shared with other calls, never deleted; a pool inbox deleted by hand is pool-inbox-deleted's, on a server of
// its own. The coordinator's ruling)

await check("DR-12 a caller's slot is freed only once both its reader and its writer have released it, and is not held again", async () => {
  // (Invariant Q, direct releases: a router's call of `fnlatch`; the latch released, the worker answers, and the router,
  // which has the end, closes the call's slot of its pool inbox at once (`close`, its last word), while the worker lets
  // it go (`letGo`) only once its watch reads the lease and finds it closed, a look later. The slot must stay held by
  // the call until the writer's release, then be freed, "freed by <handle>'s reader and writer" (decision 591, with
  // deletion on or off), and no call of a holder's after must hold it again (a late one is refused as stale); the worker
  // must not fail. The `free-on-first-word` mutant, `closing` taken on the reader's close alone (its
  // `x.writer !== "released"` dropped), frees it inside the window. No release goes through a relay: the writers
  // release directly, `owned`, and step 2f removed the relays)
  const note = `dr12-${run}`
  const asked = routed(`${mainBase}/fn/fnlatch`, { method: "POST", body: JSON.stringify({ note }), headers: { "content-type": "application/json" }, signal: ownSignal(180_000, ownOf(`${mainBase}/fn/fnlatch`)) })
    .then(async (r) => ({ status: r.status, text: await r.text() }), (e) => ({ status: 0, text: String(e) }))
  const callee = await latched(note)
  const handle = await handleOf(callee)
  const inbox = await until(`the call's slot ${handle} in a pool inbox (probed in its order)`, async () => await heldIn(handle))
  const events = streamOf(inbox)
  const mine = () => events.text().split("\n").filter((l) => l.includes(handle)).join("\n")
  const freed = new RegExp(`is freed by ${handle}'s reader and writer`)
  try {
    await releaseLatch(`${note}-latch`)
    const heard = await asked
    assert.equal(heard.status, 200, heard.text)
    // (looked at until it is freed: held by the call throughout)
    for (let looks = 0; !freed.test(mine()); looks++) {
      assert.ok(looks < 120, "the slot was not freed within 60 s of the answer")
      if ((await heldAt(inbox, handle)) === null && !freed.test(mine())) {
        // (freed between the two reads: its line comes by the stream, read again)
        await new Promise((r) => setTimeout(r, 1_000))
        assert.ok(freed.test(mine()), "the slot was freed with no line saying so")
        break
      }
      await new Promise((r) => setTimeout(r, 500))
    }
    const t = mine(), at = t.search(freed)
    const byReader = t.indexOf("is let go by its reader"), byWriter = t.indexOf("is let go by its writer")
    assert.ok(byReader >= 0 && byReader < at, `the slot was freed before its reader's close: ${t.slice(-1500)}`)
    assert.ok(byWriter >= 0 && byWriter < at, `the slot was freed before its writer's letGo: ${t.slice(-1500)}`)
    console.log(`# DR-12: the reader's close, then the writer's letGo, ${byReader < byWriter ? "in that order" : "the writer's first"}`)
  } finally { events.stop() }
  // (a call of a holder's after the slot is freed is refused there, never holding it again: looked at for 10 s, past the
  // writer's looks)
  for (const by = Date.now() + 10_000; Date.now() < by; await new Promise((r) => setTimeout(r, 1_000)))
    assert.equal(await heldAt(inbox, handle), null, "the call holds its slot again after it was freed")
  assert.equal(await heldIn(handle), undefined, "the call holds a slot of another pool inbox after its slot was freed")
  assert.ok(await known(mainComponent, inbox), `${inbox} is gone: a pool inbox is never deleted`)
  assert.ok(!/"status":"Failed"/.test(JSON.stringify(await statusOf(callee).catch(() => ({})))), "the worker failed")
})

// DR-13 (ticket 32, DR-5's class, decisions 685, 690): every handler runs `steadily`, a fiber on the sync scheduler
// with its op-count yields prevented. Under Effect's default scheduler ShemDesk's snapshot recoveries diverged (DR-5's
// run on 88c2b070, and under the `default-scheduler` mutant), by a mechanism not known: decision 685's, a busy fiber
// yielding to another's host call, was not seen (decision 690). So the property is checked directly: `steadyops`
// reports its own fiber's scheduler and whether its yields are prevented, and must say "sync" and true; the
// `default-scheduler` mutant (`steadily` the identity) fails it by that line. Beside it, an observation, not a verdict:
// `steadyops` runs `n` operations between two `get-self-metadata` host calls of its own, beside a second fiber that
// makes a `generate-idempotency-key` call, and DR-13 reports where that call lands (each entry between the marks, on
// a crossing, decision 683).
const STEADY_OPS = 200_000
await check("DR-13 a handler's fiber runs steadily: the sync scheduler, its yields prevented", async () => {
  // (its run found in its pooled worker's oplog by `tag`, unique to this run: the worker is reused, decision 598)
  const tag = `dr13-${process.pid}-${Date.now()}`
  const r = await routed(`${mainBase}/fn/steadyops`, { method: "POST", body: JSON.stringify({ n: STEADY_OPS, tag }), headers: { "content-type": "application/json" }, signal: ownSignal(60_000, routeOwn(`${mainBase}/fn/steadyops`)) })
  const text = await r.text()
  assert.equal(r.status, 200, `steadyops: ${text.slice(0, 300)}`)
  // (its answer: the worker it ran in, and its own fiber's scheduler, decision 687)
  const said = JSON.parse(JSON.parse(text))
  const worker = said.agent
  console.log(`# DR-13: steadyops's own fiber ran on the ${said.mode} scheduler, yields prevented: ${said.prevent}`)
  // (the property, said by the handler's own fiber, decision 690)
  assert.ok(said.mode === "sync" && said.prevent === true, `steadyops's own fiber ran on the ${said.mode} scheduler, yields prevented: ${said.prevent}: a handler not run steadily`)
  const entries = []
  // (paged by Golem's cursor, `next`: a pooled worker's oplog holds many runs, decision 598, and a page may hold fewer
  // entries than asked for while more follow)
  for (let from = 0; ; ) {
    const o = await fetch(`${api}/v1/components/${mainComponent}/workers/${encodeURIComponent(worker)}/oplog?from=${from}&count=500`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(60_000) })
    assert.equal(o.status, 200, `the oplog of ${worker}: ${o.status}`)
    const j = await o.json()
    const page = items(j.entries)
    entries.push(...page)
    if (!j.next || page.length === 0) break
    from = j.next.nextOplogIndex
  }
  const fn = (e) => String(e.entry.functionName ?? e.entry.function_name ?? "")
  // (this run's invocation only, by its tag: scripts/call-judges.mjs's steadyRunOf, with its mutants)
  const got = steadyRunOf(entries, tag, worker)
  if (got.refusal) {
    const at = writeEvidence("DR-13", "worker", entries.map((e) => ({ i: e.oplogIndex, type: e.entry?.type, fn: fn(e) || undefined })))
    assert.fail(`${got.refusal}${at ? ` (its oplog: ${at})` : ""}`)
  }
  const { between, run } = got
  const { calls, crossed } = otherCallsOf(got)
  console.log(`# DR-13: ${STEADY_OPS} operations, ${between.length} oplog entries between the run's marks; the other fiber's generate-idempotency-key: ${calls.length} in the run (of ${run.length} entries), ${crossed.length} between the marks`)
  // (the observation, reported only: whether the other fiber's call was made, and where it landed)
  if (calls.length === 0) console.log(`# DR-13: the other fiber's generate-idempotency-key is not in the run of ${worker} (${run.length} entries): nothing observed`)
  // (on a crossing only: each entry between the marks, its type and host function, and whatever of its source the
  // oplog gives (decision 683))
  if (crossed.length > 0) for (const e of between) {
    const all = JSON.stringify(e.entry ?? e)
    const source = [/"spanId":"([^"]+)"/.exec(all)?.[1] && `span ${/"spanId":"([^"]+)"/.exec(all)[1]}`, /fiber[=#:" ]+#?(\d+)/.exec(all)?.[1] && `fiber #${/fiber[=#:" ]+#?(\d+)/.exec(all)[1]}`].filter(Boolean).join(", ")
    console.log(`# DR-13: between the marks: ${e.oplogIndex} ${e.entry?.type ?? "?"} ${fn(e) || "-"}${source ? ` (${source})` : " (no source in the oplog)"} ${all.slice(0, 160)}`)
  }
})

process.exit(failed ? 1 : 0)
