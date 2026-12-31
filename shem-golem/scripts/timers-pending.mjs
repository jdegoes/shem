// timers-pending (test.sh's pool part, decision 599): the main component's timed function calls wait in its 16 timer
// agents (`ShemFunction("timers-<i>")`), each holding a map of pending calls with no cap.
// - timers-pending-kept: PENDING calls of `stamp` kept for two days ahead through the router (`Trigger-At`), each
//   202, are all listed in the timer agents' pending maps (`timedLook`); each agent's state size (its snapshot's
//   payload, the pending map's JSON) and the time Golem takes to replay the fullest agent (interrupted, then resumed, until its
//   `timedLook` answers every entry it held) are printed, each within its measured bound, SNAPSHOT_MAX and REPLAY_MAX.
//   While keeping them it prints `# timers-pending: <k> kept in <ms> ms` each PROGRESS_EVERY (1,000), so test.sh's
//   5-minute watchdog sees a step still working (ticket 419); the watchdog still stops one that stalls.
// - timers-pending-fired: with those pending, a call kept for 5 s on runs once, and its entry is no longer listed.
//   Mutant `fired-entry-kept` (its run leaves the entry pending: still listed). Nothing it judges needs its keep to
//   end before the time (a keep past it runs the call at once, once), so its lead is no bound; its run is waited for
//   with no deadline of its own (a firing's bound is test.sh's hang guard, ticket 294).
// - timers-pending-cancelled: with those pending, a call kept for an hour on (`PENDING_MS`: its keep, cancel and
//   listing, three steps, cannot reach it; ticket 294, as decision 810 did for timers.mjs) and cancelled through the
//   router answers `{"cancelled":true}`, and its entry is no longer listed. It is never waited past: that a cancelled
//   call never runs is timers.mjs's golem-timers-fn, a function's timer cancelled through the router and waited past.
//   Mutant `cancel-missed` (the cancel finds no entry: `{"cancelled":false}`, the entry listed).
// Bounds: measured on a server running the pool part alone (ticket 32, 2026-12-19), each said at its constant.
//   node scripts/timers-pending.mjs <run>
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on a failure. Every request and process is bounded.
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { need } from "./env.mjs"
import { agentGone } from "../src/oplog-page.ts"
import { answerOf, envelope } from "./envelope.mjs"
import { items } from "./oplog-items.mjs"

const run = process.argv[2] ?? String(Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const auth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const PENDING = 10_000, TIMER_AGENTS = 16
// (the keep step's progress cadence: about 20 to 40 s at f146m's and f146p's rates, so the watchdog sees it working)
const PROGRESS_EVERY = 1_000
/** The largest timer agent's state (its snapshot's payload), in bytes, and its replay, in ms, each four times the
 *  largest seen on a server running the pool part alone (2026-12-19: 507,695 bytes for 662 pending calls, about 770
 *  a call; 187 ms from the interrupt to the answer, the snapshot then 41 entries behind the oplog's end). */
const SNAPSHOT_MAX = 2_100_000, REPLAY_MAX = 750
/** A call kept and cancelled but never waited past is due an hour ahead (ticket 294). */
const PENDING_MS = 3_600_000
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").slice(0, 6).join(" ")}`) }
}
const say = (s) => console.log(`# timers-pending: ${s}`)
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const golem = (args, ms = 60_000) => new Promise((done) => execFile("golem", args, { encoding: "utf8", timeout: ms, maxBuffer: 512 * 1024 * 1024 }, (e, out, err) => done({ ok: !e, out: out ?? "", err: `${err ?? ""}${e?.message ?? ""}` })))
const component = await (async () => { const r = await golem(["component", "get", "-L", "shemgolem:effect-main", "--format", "json"]); return JSON.parse(r.out.slice(r.out.indexOf("{"))).componentId })()
const post = async (path, body, headers = {}, ms = 120_000) => {
  try {
    const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(ms) })
    return { status: r.status, text: await r.text() }
  } catch (e) { return { status: 0, text: String(e) } }
}
const kept = (tag, n, at) => post("/fn/stamp", { run: tag, n }, { prefer: "respond-async", "trigger-at": new Date(at).toISOString() })
const agentOf = (i) => `ShemFunction("timers-${i}")`
/** One timer agent's pending map (`timedLook`, enveloped): `{ handle, run }` for each entry, `run` its argument's tag. */
const pendingIn = async (i) => {
  const r = await golem(["agent", "invoke", "-L", "--format", "json", agentOf(i), "timedLook", ...envelope({})], 120_000)
  const line = r.out.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  if (line === undefined) throw new Error(`${agentOf(i)} timedLook: ${r.err.slice(-300)}`)
  const text = answerOf(JSON.parse(line).resultJson.value)
  return Object.assign(Object.entries(JSON.parse(text)).map(([handle, e]) => ({ handle, run: JSON.parse(e.wire).argument?.run })), { bytes: Buffer.byteLength(text) })
}
const allPending = async () => (await Promise.all(Array.from({ length: TIMER_AGENTS }, (_, i) => pendingIn(i)))).map((es, i) => ({ i, es }))
const stamped = async (tag) => {
  const r = await golem(["agent", "invoke", "-L", "--format", "json", `TriggerLog("${tag}")`, "list"])
  const line = r.out.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  if (line === undefined) throw new Error(`TriggerLog ${tag}: ${r.err.slice(-300)}`)
  return JSON.parse(JSON.parse(line).resultJson.value.value)
}
/** A timer agent's oplog. `beforeAny`: the read made before this check sent it anything, where an agent not made yet
 *  (Golem's 404, or its 400 "does not exist", `agentGone`) is an empty oplog (on a fresh server no timed call has made
 *  it); after this check's calls it must be there, and its absence throws, naming it. */
const oplog = async (agent, { beforeAny = false } = {}) => {
  const all = []
  for (let from = 1; ;) {
    const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${from}`, { headers: auth, signal: AbortSignal.timeout(30_000) })
    const text = await r.text()
    if (agentGone(r.status, text)) {
      if (beforeAny) return all
      throw new Error(`${agent} is not there after this check's timed calls: ${r.status} ${text.slice(0, 200)}`)
    }
    if (r.status !== 200) throw new Error(`${agent}'s oplog from ${from}: ${r.status} ${text.slice(0, 200)}`)
    const j = JSON.parse(text)
    const got = items(j.entries)
    all.push(...got)
    if (!j.next || got.length === 0) return all
    from = j.next.nextOplogIndex
  }
}
const typeOf = (e) => e.entry?.type ?? e.entryType ?? ""
const indexOf = (e) => Number(e.oplogIndex ?? e.index ?? 0)

const tag = `${run}-tp`
await check(`timers-pending-kept: ${PENDING} pending timed calls, all listed; snapshot and replay within their bounds`, async () => {
  // (the timer agents are shared by every timed call and never deleted, decision 599: a snapshot counts only after the
  // index each agent's oplog had before this check kept its calls, never an earlier run's)
  const starts = []
  for (let i = 0; i < TIMER_AGENTS; i++) starts.push((await oplog(agentOf(i), { beforeAny: true })).reduce((m, e) => Math.max(m, indexOf(e) + 1), 1))
  const at = Date.now() + 2 * 24 * 3600_000, t0 = Date.now()
  const answers = []
  // (a line each PROGRESS_EVERY calls kept, ticket 419: the keep step runs for minutes, 220 s on f146m, and printed
  // nothing until its end, so test.sh's 5-minute watchdog stopped it on f146p at 8848 kept while it still advanced)
  for (let k = 0; k < PENDING; k += 16) {
    answers.push(...await Promise.all(Array.from({ length: Math.min(16, PENDING - k) }, (_, d) => kept(tag, k + d, at))))
    if (Math.floor((k + 16) / PROGRESS_EVERY) > Math.floor(k / PROGRESS_EVERY) && answers.length < PENDING) say(`${answers.length} kept in ${Date.now() - t0} ms`)
  }
  const refused = answers.filter((r) => r.status !== 202)
  assert.equal(refused.length, 0, `${refused.length} not kept: ${refused.slice(0, 3).map((r) => `${r.status} ${r.text.slice(0, 200)}`).join("; ")}`)
  say(`${PENDING} kept in ${Date.now() - t0} ms`)
  const all = await allPending()
  const mine = all.map(({ i, es }) => ({ i, n: es.filter((e) => e.run === tag).length }))
  assert.equal(mine.reduce((s, x) => s + x.n, 0), PENDING, `listed: ${mine.map((x) => x.n).join(", ")}`)
  // (each agent's latest snapshot, in its oplog)
  const sizes = []
  for (let i = 0; i < TIMER_AGENTS; i++) {
    const entries = await oplog(agentOf(i))
    const snap = entries.filter((e) => /snapshot/i.test(typeOf(e)) && indexOf(e) >= starts[i]).at(-1)
    // (the snapshot's payload is the agent's state as TimedStateSchema encodes it, JSON: the pending map, which
    // `timedLook` answers as it is, its bytes; Golem's oplog entry holds a reference to the payload, not the payload)
    sizes.push({ i, entries: entries.length, snap, bytes: all[i].es.bytes })
  }
  say(`per agent (pending, oplog entries, latest snapshot at, state bytes): ${sizes.map((s) => `${mine[s.i].n}/${s.entries}/${s.snap === undefined ? "none" : indexOf(s.snap)}/${s.bytes}`).join(" ")}`)
  assert.ok(sizes.every((s) => s.snap !== undefined || mine[s.i].n === 0), `a timer agent kept this check's calls but has no snapshot since: ${sizes.filter((s) => s.snap === undefined && mine[s.i].n > 0).map((s) => `${agentOf(s.i)} (from ${starts[s.i]})`).join(", ")}`)
  const largest = Math.max(...sizes.map((s) => s.bytes))
  assert.ok(largest <= SNAPSHOT_MAX, `a snapshot of ${largest} bytes, over ${SNAPSHOT_MAX}`)
  // (the fullest agent replayed: interrupted, resumed, then asked)
  const fullest = mine.reduce((a, b) => (b.n > a.n ? b : a))
  const held = all[fullest.i].es.length
  const r0 = Date.now()
  for (const verb of ["interrupt", "resume"]) { const r = await golem(["agent", verb, "-L", agentOf(fullest.i)]); assert.ok(r.ok, `${verb} ${agentOf(fullest.i)}: ${r.err.slice(-300)}`) }
  const again = await pendingIn(fullest.i)
  const replay = Date.now() - r0
  say(`${agentOf(fullest.i)} (${held} pending) interrupted, resumed and answered in ${replay} ms; largest state ${largest} bytes`)
  assert.equal(again.length, held, `${agentOf(fullest.i)} answered ${again.length} entries after its replay, not ${held}`)
  assert.ok(replay <= REPLAY_MAX, `its replay took ${replay} ms, over ${REPLAY_MAX}`)
})

await check("timers-pending-fired: with those pending, a call that fires runs once and is no longer listed", async () => {
  const f = `${run}-tp-fired`, due = Date.now() + 5_000
  const r = await kept(f, 1, due)
  assert.equal(r.status, 202, r.text)
  while ((await stamped(f)).length === 0) await sleep(1000)
  await sleep(3000)
  const listed = (await allPending()).flatMap(({ i, es }) => es.filter((e) => e.run === f).map((e) => `${agentOf(i)} ${e.handle}`))
  assert.deepEqual(listed, [], "its entry is still pending after its run")
  assert.equal((await stamped(f)).length, 1, "it ran more than once")
})

await check("timers-pending-cancelled: with those pending, a cancelled call is no longer listed", async () => {
  const c = `${run}-tp-cancel`, due = Date.now() + PENDING_MS
  const r = await kept(c, 1, due)
  assert.equal(r.status, 202, r.text)
  const ref = JSON.parse(r.text)
  const x = await post(`/fn/stamp/timers/${encodeURIComponent(ref.timer)}/cancel`)
  assert.deepEqual([x.status, x.text], [200, '{"cancelled":true}'], "its cancel")
  const listed = (await allPending()).flatMap(({ i, es }) => es.filter((e) => e.run === c).map((e) => `${agentOf(i)} ${e.handle}`))
  assert.deepEqual(listed, [], "its entry is still pending after its cancel")
})
process.exit(failed ? 1 : 0)
