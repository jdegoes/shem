// Agents made by an earlier build of this app (scripts/old-revision/apply.sh: the same Shem, only the user code
// different, decision 566, the coordinator's ruling; before, the provider of before tickets 20 and 26, whose agents could
// not answer the current router, its inbox's `push` and reply addresses changed since): Golem keeps an agent on the revision it was made with until it is updated. Since decision 509 (ticket 102)
// Shem does not check a target's revision on the request path: an agent behind serves its old code until the deploy
// moves it (scripts/deploy.mjs, step 5: scripts/update-agents.mjs), and an agent Golem will not move makes `shem deploy
// golem` exit 1 (decision 508; core's test/cli-deploy-golem.ts GD5 and GD10 read update-agents.mjs's lines). test.sh
// runs `create` with the old revision deployed, builds, deploys and loads the current one with `--skip-agent-updates`,
// and at the end runs `check`:
//   old-agent-behind-serves: an idle agent the earlier revision made answers a call through the current router on its
//     own revision, which the call leaves as it was: no request moves it (mutant `skip-ignored`, receipt-retention-
//     mutants.mjs, applied to scripts/deploy.mjs: the deploy moves the agents all the same, and the agent is found on
//     the current revision). Its call, a ring, is a timer of the agent's own: create-skew's move of the helpers to the
//     skew protocol leaves the agent's own wakers with it, decision 672 (mutant `waker-unowned`, applied to
//     update-agents.mjs: every waker moved, so the left-behind agent's wake-ups are refused at its wakers, at the other
//     protocol, and the ring is never answered); failing, the ends of its own and its wakers' oplogs are printed;
//   old-agent-other-behind-serves: the same for another component's actor type;
//   old-agent-skew-refused: an idle agent of the skew build (this Shem at the previous protocol, a test-only build,
//     scripts/old-revision/apply-skew.sh, decision 566) is refused by the current router's call, which fails naming
//     the protocols, and neither fails the agent nor moves it (mutant `protocol-unchecked`: the callee takes the call);
//   (create-skew first puts every pool of the main component on the skew revision: each pool inbox made there or
//   moved, by update-agents.mjs's move restricted to helpers (an actor's own wakers held with it, decision 672) and then
//   to pools, `only`, decision 669, so that a nested
//   call meets a known protocol, not whichever pool inbox its handle hashes to, as window8's did)
//   old-agent-skew-nested-refused-pool: before any move, a function's cancel of the skew agent's timer is refused at
//     its pool inbox (no pool inbox absent or current, its precondition, by name): 503 ProtocolRefused, ran false,
//     naming `ShemInbox.claim` and both protocols, and the skew agent's oplog shows no invocation since;
//   old-agent-skew-nested-refused: the pools alone moved (none behind, by name), the same cancel meets the skew
//     agent's own refusal, naming alarmrun, and the router's cancel route answers 503;
//   old-agent-skew-automatic-refused: an automatic update of a sleeping waker of the skew build is refused with
//     UPDATE_REPLAY_FAILED, leaving it where it was, or (by timing) recorded as successful with the agent Failed, named
//     as Golem's G67; moved and healthy fails: the current code refuses each replayed input (decision 669's evidence
//     that a move is manual only, not a product path);
//   old-agents-moved-by-deploy: the deploy's move (update-agents.mjs, run here as step 5 runs it) moves both to their
//     component's current revision, leaves none behind, and each answers there (mutant `actors-unmoved`,
//     receipt-retention-mutants.mjs, applied to scripts/update-agents.mjs: no actor type found, nothing moved). A third
//     agent of the earlier build is kept busy through the move in a call of its own (`alarmrun.workTo`, rounds of pure
//     arithmetic ended by the clock at a deadline BUSY_FOR from its submit, past the move, no timer, submitted through
//     the current router just before; ticket 405): Golem has it Running, so its update
//     waits for the call's end, and the move names it alone as not yet on revision, `(Running)`, within its bound
//     (ticket 102's Done when);
//   old-agent-busy-moved-after-its-call: that agent's call ends (it leaves Running, by its deadline plus CALL_BOUND, its
//     answer the time it stopped, at or past the deadline), its update
//     then applies within MOVE_BOUND, and it answers there; its status, revision, updates and its call's end are said
//     whatever the outcome;
//   old-agent-queued-after-update: a ring sent to the busy agent after its manual update was asked for (`millis`
//     QUEUED_MILLIS) begins after that update is applied, on the new code (Golem queues the update first).
// (The hung agents of before ticket 26, and the router's move of them, its mover, its lease and its 503s, went with the
// mover, decision 509. A receipt an earlier Shem version submitted is not served, decision 617; a router of the old
// revision is not checked, decision 509 removed the settler.)
//   old-agent-skew-moved-serves: once moved, the skew build's agent answers.
//   node scripts/old-agents.mjs create <run>   makes the agents (create-skew: the skew build's, with it deployed)
//   node scripts/old-agents.mjs check <run> <main component id> <other component id>   checks them
// Prints `ok - <name>` or `not ok - <name>: ...` for each check; exits non-zero on any failure.
import { need, serverGroup } from "./env.mjs"
import { calibrated, calibration, deadlineIn, stall } from "shem/test-clock"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { componentsFor, ONLY, updateAgents } from "../update-agents.mjs"
import { items } from "./oplog-items.mjs"
// (a refusal named as its user knows it, decision 586: their actor, not Shem's agent type, which the reason says;
// hoisted, as checks before its place use it)
/** A refusal of Shem's own agent (`part`: "record ShemInbox", "function worker ShemFunction"), named so, never an actor. */
function shemNamed(got, part, what) {
  assert.match(got, /"kind":"shem"/, `${what}: the refusal's kind is not shem: ${got.slice(0, 400)}`)
  assert.ok(got.includes(`Unavailable: Shem's ${part}(`), `${what}: the refusal does not name Shem's ${part}: ${got.slice(0, 400)}`)
  assert.ok(got.includes(`"detail":"${part}(`), `${what}: the reason does not begin with Shem's ${part}: ${got.slice(0, 400)}`)
  assert.doesNotMatch(got, /the actor Shem/, `${what}: Shem's agent named as an actor: ${got.slice(0, 400)}`)
}
function named(got, actor, what) {
  assert.match(got, new RegExp(`"name":"${actor}"`), `${what}: the refusal does not name the actor ${actor}: ${got.slice(0, 400)}`)
  assert.match(got, new RegExp(`"detail":"${actor}/`), `${what}: the reason does not begin with the actor's call: ${got.slice(0, 400)}`)
}

const [mode, runText, main, otherComponent] = process.argv.slice(2)
const run = Number(runText)
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
/** Bounds: a call's answer (Golem holds a request while a revision loads, up to 46.4 s measured: README, Deploy); the
 *  deploy's move of two agents (update-agents.mjs's own wait is 60 s, its REST calls 30 s each). */
const CALL_BOUND = 90_000, MOVE_BOUND = 180_000
/** How soon a call refused by a callee of another protocol fails at the router: the first-call bound a router gives a
 *  call that does not start (src/shem-golem.ts's `FIRST_START`, 60 s), within the call's own bound. */
const REFUSED_BOUND = 60_000
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// (the busy agent's call, `workTo`: rounds of pure arithmetic until the clock reads its deadline, BUSY_FOR from its
// submit (ticket 405). The engine evaluates the turn three times (decide, evolve, outputs:
// shem/src/shem/internal/implement.ts); each ends at the same absolute deadline, so the count does not stretch it. Sized
// before by a calibrating `work` timed from the caller, it was a guess at the pace later: a fixed size measured once
// (2000 rounds at 60 ms) ran past 720 s on a slower pace (old-2, 2026-12-21). BUSY_FOR: past the move's listing and its
// 60 s wait, with the 30 s the check waits for Running before it. Its end: by the deadline plus CALL_BOUND, a call's
// answer here, for the turn's last round, its other evaluations and Golem's end of the invocation; the update's apply
// after the call's end is then bounded on its own, MOVE_BOUND. The mutant `calibrated` (SHEM_CLOCK_MUTANT,
// shem/test-clock) sizes it as before, from 50 rounds timed from here; with the server stopped while it calibrates
// (SHEM_PLANT_STALL=old:<ms>) its call comes out short of the move, and the check fails)
const BUSY_FOR = 150_000
let busyUntil, busyCal
const callEnd = () => busyCal ? busySent + 2 * busyCal.for(BUSY_FOR) * busyCal.perRound() : busyUntil + CALL_BOUND
const busyKey = `arg:{"run":${run + 4}}`
const busy = `ShemAlarmrun("arg:{\\"run\\":${run + 4}}")`
const ringBusy = () => fetch(`${base}/alarmrun/${encodeURIComponent(busyKey)}/ring`, { method: "POST", body: JSON.stringify({ millis: 100 }), signal: AbortSignal.timeout(CALL_BOUND) })
  .then(async (x) => `${x.status} ${await x.text()}`, (e) => `no answer: ${e.name}`)
const alarm = `ShemAlarmrun("arg:{\\"run\\":${run + 2}}")`
const otick = `ShemOtick("arg:{\\"run\\":\\"old${run}\\"}")`
const ring = () => fetch(`${base}/alarmrun/${encodeURIComponent(`arg:{"run":${run + 2}}`)}/ring`, { method: "POST", body: JSON.stringify({ millis: 100 }), signal: AbortSignal.timeout(CALL_BOUND) })
  .then(async (x) => `${x.status} ${await x.text()}`, (e) => `no answer: ${e.name}`)
// (the skew build's agent: an alarm of another run's key)
const skewKey = `arg:{"run":${run + 3}}`
const skew = `ShemAlarmrun("arg:{\\"run\\":${run + 3}}")`
// (a timer of the skew build's agent, set while the skew build is deployed: its id kept beside the server's log, for
// old-agent-skew-nested-refused)
const skewTimerFile = join(dirname(need("SHEM_GOLEM_SERVER_LOG")), `skew-timer-${run}.txt`)
// (the skew phase's records, decision 584: a created actor of the skew build's (`hrcounter`, a `create:` key, so a call
// of it asks whether it exists), a receipt of it (its record made by the skew build), and a timed function call (its
// timer agent, `timers-<i>`, the skew build's, decision 599); kept beside the server's log for the refusal checks after the deploy)
const skewFixtureFile = join(dirname(need("SHEM_GOLEM_SERVER_LOG")), `skew-fixture-${run}.json`)
const INSPECT = { authorization: "Bearer shem-inspect-test" }
const answer = (path, init = {}) => fetch(`${base}${path}`, { method: "POST", ...init, signal: AbortSignal.timeout(CALL_BOUND) })
  .then(async (x) => `${x.status} ${await x.text()}`, (e) => `no answer: ${e.name}`)
const ringSkew = () => fetch(`${base}/alarmrun/${encodeURIComponent(skewKey)}/ring`, { method: "POST", body: JSON.stringify({ millis: 100 }), signal: AbortSignal.timeout(CALL_BOUND) })
  .then(async (x) => `${x.status} ${await x.text()}`, (e) => `no answer: ${e.name}`)
const count = () => fetch(`${base}/otick/${encodeURIComponent(`arg:{"run":"old${run}"}`)}/count`, { method: "POST", body: JSON.stringify({ to: 1 }), signal: AbortSignal.timeout(CALL_BOUND) })
  .then(async (x) => `${x.status} ${await x.text()}`, (e) => `no answer: ${e.name}`)

/** Golem's REST API, JSON, throwing on a status that is not 2xx (as update-agents.mjs takes it). */
const rest = async (path, init = {}) => {
  const r = await fetch(`${api}/v1/${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, signal: init.signal ?? AbortSignal.timeout(30_000) })
  const text = await r.text()
  if (!r.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${r.status} ${text.slice(0, 300)}`)
  return text === "" ? undefined : JSON.parse(text)
}
/** Every agent of a component, through Golem's REST API (a check's listing, never a runtime path's). */
const agentsOf = async (component) => {
  const all = []
  for (let cursor; ;) {
    const page = await rest(`components/${component}/workers/find`, { method: "POST", body: JSON.stringify({ count: 500, precise: true, ...(cursor ? { cursor } : {}) }), signal: AbortSignal.timeout(120_000) })
    all.push(...(page?.workers ?? []))
    cursor = page?.cursor
    if (!cursor) return all
  }
}
/** The main component's pool inboxes (`INBOX_POOL` in src/shem-golem.ts: 16 of the pool `pool-3`). */
const POOL_INBOXES = Array.from({ length: 16 }, (_, i) => `ShemInbox("pool-3-${i}")`)
/** A component's id, by its name, through the CLI. */
const componentId = (name) => new Promise((resolve, reject) => execFile("golem", ["component", "get", "-L", name, "--format", "json"], { encoding: "utf8", timeout: 60_000 },
  (e, stdout) => { if (e) reject(e); else { try { resolve(JSON.parse(stdout.slice(stdout.indexOf("{"))).componentId) } catch (x) { reject(x) } } }))
const says = (what) => (l) => console.log(`# ${what}: ${l}`)
if (mode === "create-skew") {
  // (decision 669, the nested refusal made deterministic: every pool inbox of the main component, and every helper and
  // pool of both components, on the skew build's revision before its agents are made, so that the current build's
  // first claim of any pool inbox is refused (old-agent-skew-nested-refused-pool) until the pools are moved
  // (old-agent-skew-nested-refused). A pool inbox not made yet is made now, by a read of its slots, on the skew revision)
  for (const name of POOL_INBOXES) await new Promise((resolve, reject) => execFile("golem", ["agent", "invoke", "-L", "--format", "json", name, "slots"], { encoding: "utf8", timeout: 120_000 },
    (e, _o, stderr) => e ? reject(new Error(`${name} slots: ${stderr.slice(-300)}`)) : resolve()))
  const ids = [await componentId("shemgolem:effect-main"), await componentId("shemgolem:effect-other")]
  for (const only of ["helpers", "pool"]) {
    const moved = await updateAgents({ rest, say: says(`skew move (${only})`), err: says(`skew move (${only})`), components: await componentsFor(rest, ids), only })
    if (!moved.clean) throw new Error(`the skew build's move of its ${only} left ${moved.failed.map((f) => f.agent).join(", ")} behind`)
  }
  let a
  for (const deadline = Date.now() + 180_000; Date.now() < deadline && a !== '200 "rang"'; ) { a = await ringSkew(); if (a !== '200 "rang"') await sleep(2000) }
  if (a !== '200 "rang"') throw new Error(`the skew build's alarmrun did not answer: ${a}`)
  // (a ring three hours away, kept as the skew agent's timer: no run reaches it)
  const t = await fetch(`${base}/alarmrun/${encodeURIComponent(skewKey)}/ring`, { method: "POST", body: JSON.stringify({ millis: 100 }),
    headers: { prefer: "respond-async", "trigger-at": new Date(Date.now() + 3 * 3_600_000).toISOString() }, signal: AbortSignal.timeout(CALL_BOUND) })
  const timer = t.headers.get("shem-timer")
  if (t.status !== 202 || timer === null) throw new Error(`the skew build's alarmrun kept no timer: ${t.status} ${await t.text()}`)
  writeFileSync(skewTimerFile, timer)
  const made = await answer("/hrcounter", { body: JSON.stringify({ start: 7 }) })
  if (!made.startsWith("200 ")) throw new Error(`the skew build's hrcounter was not made: ${made.slice(0, 300)}`)
  const key = JSON.parse(made.slice(4)).key
  const submitted = await answer(`/hrcounter/${encodeURIComponent(key)}/next/receipts`, { headers: { "idempotency-key": `skew-${run}` } })
  if (!submitted.startsWith("202 ")) throw new Error(`the skew build kept no receipt: ${submitted.slice(0, 300)}`)
  const receipt = JSON.parse(submitted.slice(4)).handle
  // (attached once at the skew protocol: its end in, so a later attach only reads it)
  const ended = await answer(`/hrcounter/${encodeURIComponent(key)}/next/receipts/${encodeURIComponent(receipt)}`)
  if (ended !== "200 8") throw new Error(`the skew build's receipt did not answer: ${ended.slice(0, 300)}`)
  const timed = await answer("/fn/stamp", { body: JSON.stringify({ run: `skew-${run}`, n: 1 }), headers: { prefer: "respond-async", "trigger-at": new Date(Date.now() + 3 * 3_600_000).toISOString() } })
  if (!timed.startsWith("202 ")) throw new Error(`the skew build kept no timed function call: ${timed.slice(0, 300)}`)
  writeFileSync(skewFixtureFile, JSON.stringify({ key, receipt, timed: JSON.parse(timed.slice(4)) }))
  console.log(`made the skew build's agent for ${run}`)
  process.exit(0)
}
if (mode === "create") {
  // (an idle agent of each component, made on the old revision; Golem may hold the first request after a deploy past
  // one call's wait, so each is asked again, within 180 s)
  let a, o
  for (const deadline = Date.now() + 180_000; Date.now() < deadline && a !== '200 "rang"'; ) { a = await ring(); if (a !== '200 "rang"') await sleep(2000) }
  if (a !== '200 "rang"') throw new Error(`the old revision's alarmrun did not answer: ${a}`)
  let b
  for (const deadline = Date.now() + 180_000; Date.now() < deadline && b !== '200 "rang"'; ) { b = await ringBusy(); if (b !== '200 "rang"') await sleep(2000) }
  if (b !== '200 "rang"') throw new Error(`the old revision's busy alarmrun did not answer: ${b}`)
  for (const deadline = Date.now() + 180_000; Date.now() < deadline && !o?.includes('"result"'); ) { o = await count(); if (!o.includes('"result"')) await sleep(2000) }
  if (!o.includes('"result"')) throw new Error(`the old revision's otick did not answer: ${o}`)
  console.log(`made old agents for ${run}`)
  process.exit(0)
}

/** An agent's whole oplog, its entries in order. */
const oplogOf = async (component, name) => {
  const entries = []
  for (let from = 1; ;) {
    const j = await rest(`components/${component}/workers/${encodeURIComponent(name)}/oplog?count=200&from=${from}`)
    entries.push(...items(j.entries).map((e) => e.entry ?? e))
    if (!j.next || (j.entries ?? []).length === 0) return entries
    from = j.next.nextOplogIndex
  }
}
/** A Golem agent's metadata and its component's current revision, through the REST API. */
const agent = async (component, name) => {
  const c = await (await fetch(`${api}/v1/components/${component}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) })).json()
  const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(name)}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) })
  return { current: c.revision, ...(r.status === 200 ? await r.json() : {}) }
}
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
const behindServes = async (component, name, call, answered) => {
  const before = await agent(component, name)
  assert.ok(before.componentRevision < before.current, `not left on an earlier revision by the deploy: ${before.componentRevision} of ${before.current}`)
  const got = await call()
  // (a router's failure is kept in ShemLog `router`, traced runs only: said with the answer, so a failure says why)
  const why = answered(got) ? "" : await fetch(`${base}/~log/router`, { method: "POST", signal: AbortSignal.timeout(CALL_BOUND) })
    .then(async (x) => `; the router's log: ${x.status} ${(await x.text()).slice(-1500)}`, (e) => `; the router's log: ${e.name}`)
  // (and, failing, the oplogs' ends of the actor and of its own wakers, `wake`'s keys in src/shem-golem.ts: where its
  // timer's wake-up went)
  if (!answered(got)) {
    const key = name.slice(name.indexOf('("') + 2, -2).replace(/\\"/g, '"'), actor = name.slice(4, name.indexOf("(")).toLowerCase()
    const wakers = [0, 1, 2].map((i) => `ShemWaker("${createHash("sha256").update(JSON.stringify([actor, key, i])).digest("hex")}")`)
    for (const n of [name, ...wakers]) {
      const entries = await oplogOf(component, n).catch((e) => [{ type: `unread: ${e?.message ?? e}` }])
      for (const e of entries.slice(-25)) console.log(`# old-agent-behind-serves: ${n.slice(0, 22)} ${e.type} ${e.timestamp ?? ""} ${JSON.stringify(e).slice(0, 600)}`)
    }
  }
  assert.ok(answered(got), `it answered ${got.slice(0, 300)}${why}`)
  const after = await agent(component, name)
  assert.equal(after.componentRevision, before.componentRevision, `the call moved it, ${before.componentRevision} to ${after.componentRevision}`)
}
// (a refusal a handler's own call meets is a typed answer, never a defect: ordinary user code, a function cancelling
// the skew agent's timer, meets the skew agent's refusal in its awaited cancel, and the user hears it by name; no agent
// fails for it, decision 584. Decision 669: two cases, each deterministic. Before any move, every pool inbox is the skew
// build's (create-skew), so the call's first claim is refused, naming the pool inbox and both protocols, and nothing of it
// runs (old-agent-skew-nested-refused-pool). Then the pools alone are moved (update-agents.mjs's `only: "pool"`), the
// skew agent left behind, and the cancel meets the skew agent's refusal, naming it (old-agent-skew-nested-refused). In
// window8 the call met whichever its handle hashed to, a pool inbox or the actor)
const timer = readFileSync(skewTimerFile, "utf8").trim()
const cancelTimer = () => fetch(`${base}/fn/canceltimer`, { method: "POST", body: JSON.stringify({ actor: "alarmrun", key: skewKey, method: "ring", timer }), signal: AbortSignal.timeout(CALL_BOUND) })
  .then(async (x) => `${x.status} ${await x.text()}`, (e) => `no answer: ${e.name}`)
/** The agents of `names` not on their component's current revision, by name with theirs (absent: "absent"). */
const behindOf = async (component, names) => {
  const out = []
  for (const name of names) {
    const a = await agent(component, name)
    if (a.componentRevision === undefined) out.push(`${name} absent`)
    else if (a.componentRevision !== a.current) out.push(`${name} r${a.componentRevision} of ${a.current}`)
  }
  return out
}
await check("old-agent-skew-nested-refused-pool", async () => {
  // (precondition: every pool inbox is the skew build's, none on the current revision)
  const onCurrent = []
  for (const name of POOL_INBOXES) { const a = await agent(main, name); if (a.componentRevision === undefined || a.componentRevision === a.current) onCurrent.push(`${name} ${a.componentRevision === undefined ? "absent" : `r${a.componentRevision} (current)`}`) }
  assert.deepEqual(onCurrent, [], "precondition: pool inboxes not the skew build's")
  const before = await agent(main, skew), since = Date.now()
  const got = await cancelTimer()
  console.log(`# old-agent-skew-nested-refused-pool: ${got.slice(0, 400)}`)
  assert.match(got, /^503 /, `not answered 503: ${got.slice(0, 300)}`)
  assert.match(got, /"ProtocolRefused"/, `the user did not hear ProtocolRefused: ${got.slice(0, 400)}`)
  assert.match(got, /"ran":false/, `the refusal did not say nothing ran: ${got.slice(0, 400)}`)
  assert.match(got, /ShemInbox\.claim speaks Shem's Golem protocol \d+, and was called at protocol \d+/, `the refusal does not name the pool inbox and both protocols: ${got.slice(0, 400)}`)
  // (nothing run: the skew agent was not invoked since)
  const after = await agent(main, skew)
  assert.equal(after.componentRevision, before.componentRevision, "the call moved the skew agent")
  const started = items((await rest(`components/${main}/workers/${encodeURIComponent(skew)}/oplog?count=200&from=1`)).entries)
  const invoked = started.filter((e) => (e.entry ?? e).type === "AgentInvocationStarted" && Date.parse((e.entry ?? e).timestamp) >= since)
  assert.equal(invoked.length, 0, `the skew agent was invoked ${invoked.length} times by the refused call`)
})
await check("old-agent-skew-nested-refused", async () => {
  // (the pools moved, by the deploy's move restricted to them; precondition: none behind, every pool inbox there)
  const t0 = Date.now()
  const moved = await updateAgents({ rest, say: says("old-agent-skew-nested-refused: move (pool)"), err: says("old-agent-skew-nested-refused: move (pool)"), components: await componentsFor(rest, [main, otherComponent]), only: "pool" })
  assert.ok(moved.clean, `the move of the pools left ${moved.failed.map((f) => `${f.agent}: ${f.reason}`).join(", ")}`)
  const pools = (await agentsOf(main)).map((w) => w.agentId.agentId).filter((n) => ONLY.pool.name.test(n))
  const behind = await behindOf(main, [...new Set([...POOL_INBOXES, ...pools])])
  assert.deepEqual(behind, [], `precondition: pools behind after their move (${Date.now() - t0} ms)`)
  const before = await agent(main, skew)
  assert.ok(before.componentRevision < before.current, `not left on an earlier revision by the move: ${before.componentRevision} of ${before.current}`)
  const t1 = Date.now()
  const got = await cancelTimer()
  console.log(`# old-agent-skew-nested-refused: in ${Date.now() - t1} ms: ${got.slice(0, 400)}`)
  assert.ok(!got.startsWith("200"), `the cancel was answered as if the skew agent took it: ${got.slice(0, 300)}`)
  assert.match(got, /ProtocolRefused/, `the user did not hear ProtocolRefused: ${got.slice(0, 400)}`)
  assert.match(got, /protocol \d+, and was called at protocol \d+/, `the refusal does not name the protocols: ${got.slice(0, 400)}`)
  assert.match(got, /Unavailable/, `the refusal reached the user as something other than Unavailable: ${got.slice(0, 400)}`)
  named(got, "alarmrun", "the function's cancel")
  // (the router's cancel route, the same cancel asked over HTTP: 503, Unavailable ProtocolRefused, ran false)
  const t2 = Date.now()
  const routed = await fetch(`${base}/alarmrun/${encodeURIComponent(skewKey)}/ring/timers/${encodeURIComponent(timer)}/cancel`, { method: "POST", signal: AbortSignal.timeout(CALL_BOUND) })
    .then(async (x) => `${x.status} ${await x.text()}`, (e) => `no answer: ${e.name}`)
  console.log(`# old-agent-skew-nested-refused: the route in ${Date.now() - t2} ms: ${routed.slice(0, 400)}`)
  assert.match(routed, /^503 /, `the router's cancel route did not answer the refusal 503: ${routed.slice(0, 300)}`)
  assert.match(routed, /"ProtocolRefused"/, `the router's cancel route did not say ProtocolRefused: ${routed.slice(0, 400)}`)
  assert.match(routed, /"ran":false/, `the router's cancel route did not say the cancel did not run: ${routed.slice(0, 400)}`)
  named(routed, "alarmrun", "the router's cancel route")
  const after = await agent(main, skew)
  assert.notEqual(after.status, "Failed", `the refusal failed the skew agent: ${JSON.stringify(after).slice(0, 300)}`)
  assert.equal(after.componentRevision, before.componentRevision, `the call moved it, ${before.componentRevision} to ${after.componentRevision}`)
})
// (decision 669's evidence, not a product path: the move is manual only. An automatic update of an agent of the skew
// build replays its inputs, each refused by the current code's protocol guard, so the replay diverges. Golem then does
// one of two things, by timing (G67, ~/Documents/golem-bug-reports-2026-12-16/): it fails the update,
// UPDATE_REPLAY_FAILED, leaving the agent on its revision; or, the sleep's completion not yet delivered, it records the
// update as successful and the agent Failed at once (G67). Either is the expected outcome, named as which; moved and
// healthy fails the check, as it would mean an automatic update could cross a protocol change. The agent: the skew
// agent's waker, asleep for its 3-hour timer)
await check("old-agent-skew-automatic-refused", async () => {
  const wakers = (await agentsOf(main)).filter((w) => w.agentId.agentId.startsWith("ShemWaker(") && !w.agentId.agentId.startsWith('ShemWaker("rc:'))
  const { current, componentRevision: skewRevision } = await agent(main, skew)
  const skewWakers = wakers.filter((w) => Number(w.componentRevision) === Number(skewRevision) && w.status === "Suspended")
  assert.ok(skewWakers.length >= 1, `no waker of an earlier revision asleep: ${wakers.map((w) => `${w.agentId.agentId} r${w.componentRevision} ${w.status}`).join(", ")}`)
  const name = skewWakers[0].agentId.agentId
  await rest(`components/${main}/workers/${encodeURIComponent(name)}/update`, { method: "POST", body: JSON.stringify({ mode: "automatic", targetRevision: Number(current) }) })
  // (looked at until the update has an outcome: refused; or recorded, then the agent's status once it is not Running)
  let a, failedUpdate, succeeded
  for (const deadline = Date.now() + MOVE_BOUND; Date.now() < deadline; await sleep(1000)) {
    a = await agent(main, name)
    failedUpdate = (a.updates ?? []).find((u) => /fail/i.test(u.type ?? ""))
    succeeded = (a.updates ?? []).find((u) => u.type === "SuccessfulUpdate" && u.mode === "automatic")
    if (failedUpdate !== undefined || (succeeded !== undefined && a.status === "Failed")) break
  }
  const said = `${name}: status ${a?.status}, revision ${a?.componentRevision} of ${a?.current}, updates ${JSON.stringify(a?.updates ?? []).slice(0, 600)}`
  console.log(`# old-agent-skew-automatic-refused: ${said}`)
  if (failedUpdate !== undefined) {
    assert.match(JSON.stringify(failedUpdate), /UPDATE_REPLAY_FAILED/, `the update failed otherwise: ${JSON.stringify(failedUpdate).slice(0, 400)}`)
    assert.notEqual(a.componentRevision, a.current, `the update failed, yet the agent moved: ${said}`)
    console.log("# old-agent-skew-automatic-refused: outcome: refused, UPDATE_REPLAY_FAILED, the agent on its revision")
    return
  }
  assert.ok(succeeded !== undefined, `the automatic update had no outcome within ${MOVE_BOUND} ms: ${said}`)
  assert.equal(a.status, "Failed", `moved and healthy: the automatic update crossed the protocol change, not refused (UPDATE_REPLAY_FAILED) and not G67: ${said}`)
  console.log("# old-agent-skew-automatic-refused: outcome: G67, the update recorded as successful and the agent Failed")
})
await check("old-agent-behind-serves", () => behindServes(main, alarm, ring, (t) => t === '200 "rang"'))
await check("old-agent-other-behind-serves", () => behindServes(otherComponent, otick, count, (t) => t.startsWith("200") && t.includes('"result"')))
await check("old-agent-skew-refused", async () => {
  const before = await agent(main, skew)
  assert.ok(before.componentRevision < before.current, `not left on an earlier revision by the deploy: ${before.componentRevision} of ${before.current}`)
  // (the refusal told to the call's origin, its inbox, by the callee, decision 569: heard within the router's ordinary
  // bound for a call that does not start, `REFUSED_BOUND`, not at the call's own timeout)
  const t0 = Date.now()
  const got = await ringSkew()
  const ms = Date.now() - t0
  assert.ok(!got.startsWith("200"), `the current router's call was served by an agent of the previous protocol: ${got.slice(0, 300)}`)
  assert.ok(ms <= REFUSED_BOUND, `the refusal came after ${ms} ms, past ${REFUSED_BOUND} ms: ${got.slice(0, 200)}`)
  assert.match(got, /ProtocolRefused/, `the call did not fail as ProtocolRefused: ${got.slice(0, 400)}`)
  assert.match(got, /protocol \d+, and was called at protocol \d+/, `the refusal does not name the protocols: ${got.slice(0, 400)}`)
  const after = await agent(main, skew)
  assert.notEqual(after.status, "Failed", `the refusal failed the agent: ${JSON.stringify(after).slice(0, 300)}`)
  assert.equal(after.componentRevision, before.componentRevision, `the call moved it, ${before.componentRevision} to ${after.componentRevision}`)
  console.log(`# old-agent-skew-refused: in ${ms} ms: ${got.slice(0, 240)}`)
})
// (decision 584: a refusal is not absence, and a route that meets one answers it 503, Unavailable ProtocolRefused,
// never 404 "no actor" nor the router's 500; mutants refusal-as-absent, router-refusal-500, admit-refusal-trapped)
const fixture = JSON.parse(readFileSync(skewFixtureFile, "utf8"))
const counterAgent = `ShemHrcounter(${JSON.stringify(fixture.key)})`
const refused503 = (got, what) => {
  assert.match(got, /^503 /, `${what}: not answered 503: ${got.slice(0, 300)}`)
  assert.match(got, /"ProtocolRefused"/, `${what}: not ProtocolRefused: ${got.slice(0, 400)}`)
  assert.match(got, /"ran":false/, `${what}: not said not to have run: ${got.slice(0, 400)}`)
}
const notFailed = async (name) => {
  const a = await agent(main, name)
  assert.notEqual(a.status, "Failed", `${name} failed: ${JSON.stringify(a).slice(0, 300)}`)
  return a
}
await check("old-agent-skew-exists-refused", async () => {
  const before = await notFailed(counterAgent)
  assert.ok(before.componentRevision < before.current, `not left on an earlier revision by the deploy: ${before.componentRevision} of ${before.current}`)
  const got = await answer(`/hrcounter/${encodeURIComponent(fixture.key)}/next`)
  console.log(`# old-agent-skew-exists-refused: ${got.slice(0, 300)}`)
  assert.doesNotMatch(got, /^404 /, `a refusal read as no such actor: ${got.slice(0, 300)}`)
  refused503(got, "a call of the skew build's created actor")
  named(got, "hrcounter", "a call of the skew build's created actor")
  await notFailed(counterAgent)
})
await check("old-agent-skew-receipt-refused", async () => {
  const got = await answer(`/hrcounter/${encodeURIComponent(fixture.key)}/next/receipts/${encodeURIComponent(fixture.receipt)}`)
  console.log(`# old-agent-skew-receipt-refused: ${got.slice(0, 300)}`)
  refused503(got, "an attach to the skew build's receipt")
  named(got, "hrcounter", "an attach to the skew build's receipt")
  await notFailed(counterAgent)
})
await check("old-agent-skew-listing-refused", async () => {
  const t0 = Date.now()
  const r = await fetch(`${base}/?calls&state=all&limit=1000`, { headers: INSPECT, signal: AbortSignal.timeout(CALL_BOUND) })
    .then(async (x) => `${x.status} ${await x.text()}`, (e) => `no answer: ${e.name}`)
  console.log(`# old-agent-skew-listing-refused: in ${Date.now() - t0} ms: ${r.slice(0, 300)}`)
  refused503(r, "the calls listing over the skew build's record and timer agent")
  // (named as what refused, Shem's own, never as an actor, decision 586: no user's name is known for a record or a
  // function worker that refuses, as its owner is in the state it will not show; the receipts are read first, then
  // the functions' timer agents, alone with `kind=timed`)
  shemNamed(r, "record ShemInbox", "the calls listing")
  const timed = await fetch(`${base}/?calls&kind=timed`, { headers: INSPECT, signal: AbortSignal.timeout(CALL_BOUND) })
    .then(async (x) => `${x.status} ${await x.text()}`, (e) => `no answer: ${e.name}`)
  console.log(`# old-agent-skew-listing-refused: timed: ${timed.slice(0, 300)}`)
  refused503(timed, "the timed calls listing over the skew build's timer agent")
  shemNamed(timed, "function worker ShemFunction", "the timed calls listing")
})
await check("old-agent-skew-inspect-refused", async () => {
  const r = await fetch(`${base}/alarmrun/${encodeURIComponent(skewKey)}`, { headers: INSPECT, signal: AbortSignal.timeout(CALL_BOUND) })
    .then(async (x) => `${x.status} ${await x.text()}`, (e) => `no answer: ${e.name}`)
  console.log(`# old-agent-skew-inspect-refused: ${r.slice(0, 300)}`)
  refused503(r, "an inspection of the skew build's actor")
  named(r, "alarmrun", "an inspection of the skew build's actor")
})
await check("old-agent-skew-actor-calls-refused", async () => {
  for (const kind of ["open", "timed"]) {
    const r = await fetch(`${base}/?calls&actor=alarmrun&key=${encodeURIComponent(skewKey)}&kind=${kind}`, { headers: INSPECT, signal: AbortSignal.timeout(CALL_BOUND) })
      .then(async (x) => `${x.status} ${await x.text()}`, (e) => `no answer: ${e.name}`)
    console.log(`# old-agent-skew-actor-calls-refused: ${kind}: ${r.slice(0, 300)}`)
    refused503(r, `the skew build's actor's ${kind} calls`)
    // (each answered by the actor's own look, `inspect` or `timed`, never by a function worker's refusal, decision 589)
    named(r, "alarmrun", `the skew build's actor's ${kind} calls`)
  }
})
await check("old-agent-skew-record-refused", async () => {
  // (the actor alone moved to the current code, by Golem's own per-agent update, its record left on the skew build's:
  // the actor's look meets the record's refusal of `admit`, and answers it as its own refusal, by name)
  const before = await notFailed(counterAgent)
  const u = await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(counterAgent)}/update`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({ mode: "manual", targetRevision: Number(before.current), disableWakeup: true }), signal: AbortSignal.timeout(30_000) })
  assert.ok(u.status === 200 || u.status === 204, `the actor's update was not taken: ${u.status} ${(await u.text()).slice(0, 200)}`)
  // (a manual update is applied at the agent's next idle moment: a call wakes it, then it is looked at until moved)
  const t0 = Date.now()
  let moved
  for (const deadline = Date.now() + MOVE_BOUND; Date.now() < deadline; await sleep(1000)) {
    moved = await agent(main, counterAgent)
    if (moved.componentRevision === before.current) break
  }
  assert.equal(moved?.componentRevision, before.current, `the actor was not moved within ${MOVE_BOUND} ms: ${JSON.stringify(moved).slice(0, 300)}`)
  console.log(`# old-agent-skew-record-refused: the actor moved in ${Date.now() - t0} ms`)
  const got = await answer(`/hrcounter/${encodeURIComponent(fixture.key)}/next/receipts/${encodeURIComponent(fixture.receipt)}`)
  console.log(`# old-agent-skew-record-refused: ${got.slice(0, 400)}`)
  refused503(got, "an attach to the skew build's record through the moved actor")
  named(got, "hrcounter", "an attach to the skew build's record through the moved actor")
  assert.match(got, /look could not answer/, `the refusal is not the actor's look's: ${got.slice(0, 400)}`)
  await notFailed(counterAgent)
})
let busySent, busyReceipt, queuedSent
/** The queued ring's argument, its mark in the busy agent's oplog. */
const QUEUED_MILLIS = 4321
/** The busy agent as it is: its status, revision, updates and its call's end (or that it has none yet), said whatever
 *  the check's outcome. */
const busyNow = async () => {
  const a = await agent(main, busy)
  const end = busyReceipt === undefined ? "no receipt" : await fetch(`${base}/alarmrun/${encodeURIComponent(busyKey)}/${busyCal ? "work" : "workTo"}/receipts/${encodeURIComponent(busyReceipt)}`, { method: "POST", signal: AbortSignal.timeout(5_000) })
    .then(async (x) => `${x.status} ${(await x.text()).slice(0, 200)}`, (e) => `no end within 5 s (${e.name})`)
  return `status ${a.status}, revision ${a.componentRevision} of ${a.current}, updates ${JSON.stringify(a.updates ?? []).slice(0, 300)}; its call: ${end}`
}
await check("old-agents-moved-by-deploy", async () => {
  // (the busy agent's call, submitted (its receipt route: 202 with its handle), so no caller waits on it: Running
  // before the move lists it. A `Prefer: respond-async` request is a trigger, answered 202 with no body)
  const before = await agent(main, busy)
  assert.ok(before.componentRevision < before.current, `the busy agent is not behind: ${before.componentRevision} of ${before.current}`)
  // (under the mutant `calibrated`, as before: a `work` of 50 rounds timed from here, the planted slow machine stopping
  // the server there, then the rounds for BUSY_FOR)
  busyCal = calibrated() ? calibration(50, 1) : undefined
  if (busyCal) {
    busyCal.begin(); stall("old", serverGroup())
    const cal = await answer(`/alarmrun/${encodeURIComponent(busyKey)}/work`, { body: JSON.stringify({ rounds: busyCal.rounds }) })
    busyCal.end()
    assert.match(cal, /^200 "50 rounds, \d+"/, `the calibrating work: ${cal.slice(0, 300)}`)
    console.log(`# old-agents-moved-by-deploy: calibrated: a work round ${busyCal.perRound().toFixed(1)} ms as a caller sees it; the busy call ${busyCal.for(BUSY_FOR)} rounds`)
  } else stall("old", serverGroup())
  busyUntil = deadlineIn(BUSY_FOR)
  const sent = busyCal ? await answer(`/alarmrun/${encodeURIComponent(busyKey)}/work/receipts`, { body: JSON.stringify({ rounds: busyCal.for(BUSY_FOR) }) })
    : await answer(`/alarmrun/${encodeURIComponent(busyKey)}/workTo/receipts`, { body: JSON.stringify({ until: busyUntil }) })
  assert.ok(sent.startsWith("202 "), `the busy agent's work was not taken: ${sent.slice(0, 300)}`)
  busySent = Date.now()
  busyReceipt = JSON.parse(sent.slice(4)).handle
  let status
  for (const deadline = Date.now() + 30_000; Date.now() < deadline && status !== "Running"; await sleep(250)) status = (await agent(main, busy)).status
  assert.equal(status, "Running", `the busy agent was not Running within 30 s`)
  const t0 = Date.now()
  // (its premise: the busy agent was in its call when the move began, not only before it)
  const began = await agent(main, busy)
  assert.equal(began.status, "Running", `the busy agent was not busy when the move began, ${t0 - busySent} ms after its call was sent: status ${began.status}`)
  const out = await new Promise((resolve) => execFile("node", ["scripts/update-agents.mjs", main, otherComponent], { encoding: "utf8", timeout: MOVE_BOUND, killSignal: "SIGKILL" },
    (e, stdout, stderr) => resolve({ code: e ? (e.killed ? "killed" : e.code) : 0, text: `${stdout}${stderr}` })))
  assert.equal(out.code, 0, `update-agents: ${out.code} after ${Date.now() - t0} ms: ${out.text.slice(-500)}`)
  assert.doesNotMatch(out.text, /left on their old revision|stays on its old revision/, out.text.slice(-500))
  // (an actor's update by snapshot is applied at its next idle moment: each looked at until it is, within the bound)
  for (const [component, name] of [[main, alarm], [otherComponent, otick], [main, skew]]) {
    let a
    for (const deadline = t0 + MOVE_BOUND; Date.now() < deadline; await sleep(1000)) {
      a = await agent(component, name)
      if (a.componentRevision === a.current) break
    }
    assert.equal(a.componentRevision, a.current, `${name} still on revision ${a.componentRevision} of ${a.current} after ${Date.now() - t0} ms: ${out.text.slice(-300)}`)
  }
  // (after the moves, as the mutant actors-unmoved reads its failure there: the busy agent named, alone, as not yet moved: its update queued behind its call)
  const late = out.text.split("\n").filter((l) => l.includes("not yet on revision"))
  assert.ok(late.length === 1 && late[0].includes(`${busy} (Running)`), `the busy agent not named as not yet moved: ${late.join(" | ") || out.text.slice(-500)}`)
  for (const name of [alarm, otick, skew]) assert.ok(!late[0].includes(name), `${name} named as not yet moved: ${late[0]}`)
  const still = await agent(main, busy)
  assert.ok(still.componentRevision < still.current, `the busy agent moved during its call: ${still.componentRevision}`)
  // (decision 669's premise, R3: a call sent to an agent whose manual update is queued runs after the update, on the new
  // code: a ring triggered now, behind the busy call and its queued update; old-agent-queued-after-update reads its
  // agent's oplog)
  queuedSent = Date.now()
  const queued = await answer(`/alarmrun/${encodeURIComponent(busyKey)}/ring`, { body: JSON.stringify({ millis: QUEUED_MILLIS }), headers: { prefer: "respond-async" } })
  assert.ok(queued.startsWith("202"), `the ring queued behind the update was not taken: ${queued.slice(0, 300)}`)
  // (and still in its call when the move has named it: Running, timed from the submit)
  // (its state read only on a failure: busyNow attaches the call's receipt, and an attach given up on mid-call would
  // reach a call that must run on; a template given to assert is built whatever the outcome)
  if (still.status !== "Running") assert.fail(`the busy agent was not Running when the move ended, ${Date.now() - busySent} ms after its call was sent: ${await busyNow()}`)
  const [r, c] = [await ring(), await count()]
  assert.equal(r, '200 "rang"', `moved, alarmrun answered ${r.slice(0, 300)}`)
  assert.ok(c.startsWith("200") && c.includes('"result"'), `moved, otick answered ${c.slice(0, 300)}`)
  console.log(`# old-agents-moved-by-deploy: both moved in ${Date.now() - t0} ms`)
})
await check("old-agent-busy-moved-after-its-call", async () => {
  assert.ok(busySent !== undefined, "its call was never sent")
  // (first its call's end: the agent leaves Running; then its queued update, applied at that idle moment)
  // (while it waits, the agent's status said once a minute: its metadata only, never an attach of its receipt, whose
  // caller going away would interrupt the call)
  let a, ended, said = Date.now()
  for (const deadline = callEnd(); Date.now() < deadline; await sleep(1000)) {
    a = await agent(main, busy)
    if (a.status !== "Running" || a.componentRevision === a.current) { ended = Date.now(); break }
    if (Date.now() - said >= 60_000) { said = Date.now(); console.log(`# old-agent-busy-moved-after-its-call: waiting for its call's end, at ${Date.now() - busySent} ms: status ${a.status}, revision ${a.componentRevision} of ${a.current}`) }
  }
  if (ended === undefined) {
    const now = await busyNow()
    console.log(`# old-agent-busy-moved-after-its-call: at ${Date.now() - busySent} ms: ${now}`)
    // (what it is doing, and what of the component is still behind, said for the trace)
    const entries = await oplogOf(main, busy)
    for (const e of entries.slice(-40)) console.log(`# old-agent-busy-moved-after-its-call: oplog ${e.type} ${e.timestamp ?? ""} ${JSON.stringify(e).slice(0, 400)}`)
    for (const w of await agentsOf(main)) if (Number(w.componentRevision) < Number(a?.current ?? Infinity) || w.status !== "Idle") console.log(`# old-agent-busy-moved-after-its-call: agent ${w.agentId.agentId}: ${w.status}, revision ${w.componentRevision}, ${JSON.stringify(w.updates ?? []).slice(0, 300)}`)
    assert.fail(`its call did not end by ${callEnd() - busySent} ms after it was sent (${busyCal ? `twice its calibrated ${(busyCal.for(BUSY_FOR) * busyCal.perRound()).toFixed(0)} ms` : `its deadline, ${busyUntil - busySent} ms, and CALL_BOUND`}): ${now}`)
  }
  // (its answer read at its end: the rounds it ran; its duration is the check's own clock, submitted to ended)
  const answered = await fetch(`${base}/alarmrun/${encodeURIComponent(busyKey)}/${busyCal ? "work" : "workTo"}/receipts/${encodeURIComponent(busyReceipt)}`, { method: "POST", signal: AbortSignal.timeout(CALL_BOUND) })
    .then(async (x) => `${x.status} ${(await x.text()).slice(0, 300)}`, (e) => `no answer: ${e.name}`)
  console.log(`# old-agent-busy-moved-after-its-call: its call ended ${ended - busySent} ms after it was sent (its deadline ${busyUntil - busySent} ms) and answered ${answered}`)
  // (the turn lasted its time, as RR16's does: seen ended at or after its deadline, BUSY_FOR from its submit, by the
  // check's own clock, whichever way it was sized; a turn sized by calibrated rounds runs short when the machine is
  // loaded between the calibration and the call, and then proves nothing of a move past a busy agent)
  assert.ok(ended >= busyUntil, `its call lasted ${ended - busySent} ms, not ${busyUntil - busySent} ms: it ended before its deadline${busyCal ? ` (calibrated: a round ${busyCal.perRound().toFixed(1)} ms, ${busyCal.for(BUSY_FOR)} rounds)` : ""}; ${answered}`)
  if (busyCal) assert.match(answered, new RegExp(`^200 "${busyCal.for(BUSY_FOR)} rounds, \\d+"`), `its call did not answer its rounds: ${answered}; ${await busyNow()}`)
  else {
    const m = /^200 "stopped (\d+)"/.exec(answered)
    assert.ok(m !== null && Number(m[1]) >= busyUntil, `its call did not answer a stop at or past its deadline (${busyUntil}): ${answered}; ${await busyNow()}`)
  }
  for (const deadline = ended + MOVE_BOUND; Date.now() < deadline && a.componentRevision !== a.current; await sleep(1000)) a = await agent(main, busy)
  const now = await busyNow()
  console.log(`# old-agent-busy-moved-after-its-call: its call ended by ${ended - busySent} ms, moved ${a.componentRevision === a.current ? `by ${Date.now() - busySent} ms` : "not"}: ${now}`)
  assert.equal(a.componentRevision, a.current, `still on revision ${a.componentRevision} of ${a.current} ${Date.now() - ended} ms after its call ended: ${now}`)
  const r = await ringBusy()
  assert.equal(r, '200 "rang"', `moved, the busy agent answered ${r.slice(0, 300)}`)
})
await check("old-agent-queued-after-update", async () => {
  assert.ok(queuedSent !== undefined, "the queued ring was never sent")
  const entries = await oplogOf(main, busy)
  const types = entries.map((e) => e.type)
  const updated = types.lastIndexOf("SuccessfulUpdate")
  const ring = entries.findIndex((e) => e.type === "AgentInvocationStarted" && JSON.stringify(e).includes(String(QUEUED_MILLIS)))
  console.log(`# old-agent-queued-after-update: its update at entry ${updated}, the queued ring begun at ${ring}, of ${entries.length}`)
  assert.ok(updated >= 0, "no update applied")
  assert.ok(ring >= 0, "the queued ring never began")
  assert.ok(ring > updated, `the ring queued behind the update began before it, on the old code: ${types.slice(Math.min(ring, updated), Math.max(ring, updated) + 1).join(" ")}`)
})
await check("old-agent-skew-moved-serves", async () => {
  const r = await ringSkew()
  assert.equal(r, '200 "rang"', `moved, the skew build's alarmrun answered ${r.slice(0, 300)}`)
})
process.exit(failed ? 1 : 0)
