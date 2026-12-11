// Agents made by an earlier revision of the Golem provider (scripts/old-revision/shem-golem.ts, from before tickets 20
// and 26): Golem keeps an agent on the revision it was made with, so such an agent kept completing a router request's
// promise (and hung for good once the request's caller had gone, ticket 26) and left a receipt interrupted by its
// attach without an end (ticket 20). The router now moves an actor's agent to the current revision before addressing
// it, one move at a time (`ShemMover`), and answers 503 for an agent it cannot move. test.sh runs `create` with the old
// revision deployed, builds the current one, starts `long` (a call through the old router that ends after the deploy),
// deploys, runs `move-long` at once (which moves that call's actor mid-call), and at the end runs `check`.
//   node scripts/old-agents.mjs create <run>   makes the agents (some hung, as before the fix), notes them in golem-temp
//   node scripts/old-agents.mjs long <run>     a ring of 50 s through the old router; writes its answer to golem-temp
//   node scripts/old-agents.mjs move-long <run>   a call to that ring's actor through the new router (moving its agent)
//   node scripts/old-agents.mjs check <run> <main component id> <other component id>   checks them on the current revision
//   node scripts/old-agents.mjs create-long <run>, then check-long <run> <main component id>: only the old router's
//     call (test.sh tries it again if the move came after that call's end: Golem held the first request after the
//     deploy, once about 60 s, so the scenario did not happen)
// Prints `ok - <name>` or `not ok - <name>: ...` for each check; exits non-zero on any failure.
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Http, Invocation, ShemProvider } from "shem"

const [mode, runText, main, otherComponent] = process.argv.slice(2)
const run = Number(runText)
const base = "http://localhost:9006/shem"
const api = (process.env.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const notes = new URL(`../golem-temp/old-agents-${run}.json`, import.meta.url)
const longAnswer = new URL(`../golem-temp/old-agents-long-${run}.json`, import.meta.url)
const LONG = 50000   // (under the 60 s Golem gives a router request)
const alarm = (r) => `ShemAlarmrun("arg:{\\"run\\":${r}}")`
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const HrCounter = Actor.define("hrcounter", {
  make: { start: Schema.Number },
  methods: { next: { result: Schema.Number }, hang: { result: Schema.Number }, open: { result: Schema.Number } }
})
const go = (effect) => Effect.runPromise(Effect.provide(effect, ShemProvider.remote({ actors: [HrCounter] }).pipe(Layer.provideMerge(Http.provider(base)))))
const ring = (r, millis, ms) => fetch(`${base}/alarmrun/${encodeURIComponent(`arg:{"run":${r}}`)}/ring`, { method: "POST", body: JSON.stringify({ millis }), signal: AbortSignal.timeout(ms) })
  .then(async (x) => `${x.status} ${await x.text()}`, (e) => `no answer: ${e.name}`)
/** A call left by its caller at 0.7 s that ends at 2 s, with no caller (what hung an agent of the old revision). */
const leave = async (r) => { await ring(r, 2000, 700); await sleep(3500) }
/** A Golem agent's metadata, through the REST API. */
const agent = async (component, name) => {
  const c = await (await fetch(`${api}/v1/components/${component}`, { headers: { authorization: `Bearer ${token}` } })).json()
  const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(name)}`, { headers: { authorization: `Bearer ${token}` } })
  return { current: c.revision, ...(r.status === 200 ? await r.json() : {}) }
}
/** An agent's oplog, through the REST API. */
const oplog = async (component, name) => {
  const all = []
  for (let from = 1; ;) {
    const j = await (await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(name)}/oplog?count=100&from=${from}`, { headers: { authorization: `Bearer ${token}` } })).json()
    all.push(...j.entries)
    if (!j.next || j.entries.length === 0) return all
    from = j.next.nextOplogIndex
  }
}
/** Hang an agent of the old revision: a call left by its caller, then ended (again if the router outlived the call, so
 *  the end found its promise open: up to three times). */
const hang = async (r) => {
  // the agent must first exist and answer: Golem may hold the first request after a deploy past its caller's wait,
  // and a hang counted from that timeout made no agent at all (the check then made a fresh one on the current
  // revision, with no update to find)
  let first
  for (const deadline = Date.now() + 180000; Date.now() < deadline;) {
    first = await ring(r, 100, 90000)
    if (first === '200 "rang"') break
    await sleep(2000)
  }
  if (first !== '200 "rang"') throw new Error(`the old revision's agent did not answer: ${first}`)
  let stuck
  for (let attempt = 0; attempt < 3; attempt++) {
    await leave(r)
    stuck = await ring(r, 100, 5000)
    if (stuck === "no answer: TimeoutError") return
    if (!stuck.startsWith("200")) throw new Error(`the old revision neither answered nor hung: ${stuck}`)
  }
  throw new Error(`the old revision did not hang: ${stuck}`)
}
/** A Golem REST POST on an agent of the main component. */
const restPost = async (component, name, sub, body) => fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(name)}${sub}`, {
  method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body)
}).then(async (r) => `${r.status} ${await r.text()}`)
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}

if (mode === "create-long") {
  // (only the idle agent `long` calls: test.sh's second try of old-router-end-after-move)
  await ring(run + 4, 100, 30000)
  console.log(`made old agents for ${run}`)
  process.exit(0)
}
if (mode === "create") {
  // (a) agents hung on the old revision: a call left by its caller, then ended (one for each check)
  await hang(run + 1)
  await hang(run + 3)
  await hang(run + 5)
  // (e) an idle agent, which `long` calls through the old router
  await ring(run + 4, 100, 30000)
  // (f) an agent hung on the old revision that the mover will not revert: a revert after its stuck call (here one that
  // drops its last entry, a control entry), which reverting again would undo; so it cannot be moved
  await hang(run + 6)
  const comp = execFileSync("golem", ["component", "get", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  const component = JSON.parse(comp.slice(comp.indexOf("{"))).componentId
  const path = `${api}/v1/components/${component}/workers/${encodeURIComponent(alarm(run + 6))}`
  const post = (sub, body) => fetch(`${path}${sub}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }).then(async (r) => `${r.status} ${await r.text()}`)
  await post("/interrupt", {})
  const entries = await oplog(component, alarm(run + 6))
  const last = entries[entries.length - 1]
  const reverted = await post("/revert", { type: "RevertToOplogIndex", lastOplogIndex: last.oplogIndex - 1 })
  if (!reverted.startsWith("200")) throw new Error(`could not revert the last entry (${last.entry.type}) of the unmovable agent: ${reverted}`)
  await post("/interrupt", {})
  await post("/resume", {})
  // (b) an idle agent of the old revision, to leave a call to later (ticket 26 on an agent made before it)
  await ring(run + 2, 100, 30000)
  // (c) a receipt submitted to an agent of the old revision (its keeper's address has no `record`, ticket 20)
  const made = await go(Effect.gen(function* () {
    const c = yield* Actor.create(HrCounter)({ start: 0 })
    const r = yield* c.hang.submit()
    return { id: Actor.idOf(c), receipt: r }
  }))
  // (d) another component's actor type, made on the old revision
  const other = await fetch(`${base}/otick/${encodeURIComponent(`arg:{"run":"old${run}"}`)}/count`, { method: "POST", body: JSON.stringify({ to: 1 }) }).then((x) => x.text())
  assert.ok(other.includes('"result"'), other)
  writeFileSync(notes, JSON.stringify(made))
  console.log(`made old agents for ${run}`)
  process.exit(0)
}
if (mode === "long") {
  const started = Date.now()
  const answer = await ring(run + 4, LONG, LONG + 240000)
  writeFileSync(longAnswer, JSON.stringify({ answer, started, ended: Date.now() }))
  process.exit(0)
}
if (mode === "move-long") {
  const started = Date.now()
  const answer = await ring(run + 4, 100, 120000)
  console.log(`moved: ${answer} in ${Date.now() - started} ms`)
  process.exit(0)
}

// a call made through a router of the old revision, whose actor the new router moved mid-call, ends for its caller:
// the new code completes the old router's promise (by a settler), not only its inbox
const checkLong = () => check("old-router-end-after-move", async () => {
  for (const deadline = Date.now() + LONG + 240000; !existsSync(longAnswer) && Date.now() < deadline;) await sleep(2000)
  const long = JSON.parse(readFileSync(longAnswer, "utf8"))
  const a = await agent(main, alarm(run + 4))
  assert.equal(a.componentRevision, a.current, `the agent was not moved: ${a.componentRevision}`)
  const moved = (await oplog(main, alarm(run + 4))).find((e) => e.entry.type === "SuccessfulUpdate")
  assert.ok(moved && Date.parse(moved.entry.timestamp) < long.started + LONG, `moved after the call's end: ${moved?.entry.timestamp}`)
  assert.equal(long.answer, '200 "rang"', `the old router's call answered ${long.answer} after ${long.ended - long.started} ms`)
})
if (mode === "check-long") {
  await checkLong()
  process.exit(failed ? 1 : 0)
}
const made = JSON.parse(readFileSync(notes, "utf8"))
await check("old-agent-hung-recovers", async () => {
  const before = await agent(main, alarm(run + 1))
  assert.ok(before.componentRevision < before.current, `the agent was not made on an earlier revision: ${before.componentRevision}`)
  const started = Date.now()
  const got = await ring(run + 1, 100, 90000)
  assert.equal(got, '200 "rang"', `the agent hung on the old revision answered ${got} after ${Date.now() - started} ms`)
  const a = await agent(main, alarm(run + 1))
  assert.equal(a.componentRevision, a.current, `still on revision ${a.componentRevision}`)
  // (its update loaded its snapshot, then replayed the stuck invocation's history after it on the new code)
  const updated = (await oplog(main, alarm(run + 1))).filter((e) => e.entry.type === "SuccessfulUpdate")
  assert.equal(updated.length, 1, JSON.stringify(updated.map((e) => e.entry)))
  assert.ok(typeof updated[0].entry.snapshotAssistedDetails?.snapshotIndex === "number", `not snapshot-assisted: ${JSON.stringify(updated[0].entry).slice(0, 300)}`)
})
// one move at a time: concurrent requests to a hung agent wait for one move (one revert, one update), and all answer
// (four at once, then eight more every 250 ms: each finds the agent mid-move, at a later step)
await check("old-agent-concurrent-move", async () => {
  const got = await Promise.all([...[0, 0, 0, 0], ...[1, 2, 3, 4, 5, 6, 7, 8].map((i) => i * 250)].map((at) => sleep(at).then(() => ring(run + 3, 100, 120000))))
  assert.deepEqual(got, got.map(() => '200 "rang"'))
  const entries = await oplog(main, alarm(run + 3))
  const count = (t) => entries.filter((e) => e.entry.type === t).length
  assert.deepEqual([count("Revert"), count("SuccessfulUpdate"), count("FailedUpdate")], [1, 1, 0], `reverts and updates: ${entries.filter((e) => /Revert|Update|Interrupted|Resumed/.test(e.entry.type)).map((e) => `${e.oplogIndex} ${e.entry.type}`).join(", ")}`)
})
// a router that died mid-move (between its interrupt and its resume) leaves the agent interrupted: the next request
// still moves it (before, it queued an update by snapshot, which an interrupted agent never takes, and then sent the
// request to the stuck agent); and one whose caller goes mid-move ends, but the move (a durable mover's) finishes
await check("old-agent-router-gone-mid-move", async () => {
  const interrupted = await restPost(main, alarm(run + 5), "/interrupt", {})
  assert.ok(interrupted.startsWith("200"), interrupted)
  await ring(run + 5, 100, 300)
  let a
  for (const deadline = Date.now() + 90000; Date.now() < deadline; await sleep(1000)) {
    a = await agent(main, alarm(run + 5))
    if (a.componentRevision === a.current && a.status === "Idle") break
  }
  assert.deepEqual([a.componentRevision, a.status], [a.current, "Idle"], "the agent was left behind")
  const got = await ring(run + 5, 100, 30000)
  assert.equal(got, '200 "rang"')
})
// an agent that cannot be moved (hung, with a revert after its stuck call) is refused loudly: 503, not sent the request
// (before, the request went to the hung agent and waited for ever)
await check("old-agent-unmovable-503", async () => {
  const before = await agent(main, alarm(run + 6))
  assert.ok(before.componentRevision < before.current, `not on an earlier revision: ${before.componentRevision}`)
  const started = Date.now()
  const r = await fetch(`${base}/alarmrun/${encodeURIComponent(`arg:{"run":${run + 6}}`)}/ring`, { method: "POST", body: JSON.stringify({ millis: 100 }), signal: AbortSignal.timeout(120000) })
    .then(async (x) => ({ status: x.status, text: await x.text() }), (e) => ({ status: 0, text: e.name }))
  assert.equal(r.status, 503, `${before.status}: ${r.status} ${r.text} after ${Date.now() - started} ms`)
  assert.match(r.text, /could not be moved/)
})
await checkLong()
await check("old-agent-caller-gone-then-end", async () => {
  const before = await agent(main, alarm(run + 2))
  assert.ok(before.componentRevision < before.current, `the agent was not made on an earlier revision: ${before.componentRevision}`)
  await ring(run + 2, 100, 90000)
  await leave(run + 2)
  const started = Date.now()
  const got = await ring(run + 2, 100, 30000)
  assert.equal(got, '200 "rang"', `a later call answered ${got} after ${Date.now() - started} ms`)
  assert.ok(Date.now() - started < 10000, `a later call took ${Date.now() - started} ms`)
})
await check("old-receipt-reattach-interrupted", () => go(Effect.gen(function* () {
  const c = Actor.fromId(HrCounter)(made.id)
  const r = made.receipt
  const first = yield* Effect.exit(Effect.timeout(Effect.flatMap(Invocation.attach(HrCounter)(r), (call) => call), "2 seconds"))
  assert.ok(Exit.isFailure(first) && !Exit.hasInterrupts(first), "the first attach timed out")
  let open = -1
  for (let i = 0; i < 20 && open !== 0; i++) { yield* Effect.promise(() => sleep(1000)); open = yield* c.open() }
  assert.equal(open, 0, "the invocation was not interrupted")
  for (const n of [1, 2]) {
    const started = Date.now()
    const again = yield* Effect.exit(Effect.timeout(Effect.flatMap(Invocation.attach(HrCounter)(r), (call) => call), "30 seconds"))
    assert.ok(Exit.isFailure(again) && Exit.hasInterrupts(again), `attach ${n} after the interruption did not end interrupted (${Date.now() - started} ms): ${again}`)
    assert.ok(Date.now() - started < 10000, `attach ${n} took ${Date.now() - started} ms`)
  }
})))
await check("old-agent-other-component", async () => {
  const name = `ShemOtick("arg:{\\"run\\":\\"old${run}\\"}")`
  const before = await agent(otherComponent, name)
  assert.ok(before.componentRevision < before.current, `the agent was not made on an earlier revision: ${before.componentRevision}`)
  const got = await fetch(`${base}/otick/${encodeURIComponent(`arg:{"run":"old${run}"}`)}/count`, { method: "POST", body: JSON.stringify({ to: 1 }), signal: AbortSignal.timeout(90000) }).then((x) => x.text())
  assert.ok(got.includes('"result"'), got)
  const after = await agent(otherComponent, name)
  assert.equal(after.componentRevision, after.current, `still on revision ${after.componentRevision}`)
})
process.exit(failed ? 1 : 0)
