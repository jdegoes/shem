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
import { execFile, execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { createServer as createHttpServer } from "node:http"
import { createServer } from "node:net"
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
  .then(async (x) => `${x.status} ${await x.text()}`)
  // (a body cut off after its headers, as a router that ends mid-answer leaves it, is no answer too)
  .catch((e) => `no answer: ${e.name}`)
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
    // (a connection cut, not a timeout, is neither: try again)
    if (!stuck.startsWith("200") && !stuck.startsWith("no answer: ")) throw new Error(`the old revision neither answered nor hung: ${stuck}`)
  }
  throw new Error(`the old revision did not hang: ${stuck}`)
}
/** The promise in the reply-to of an `invoke` wire an actor agent's invocation carries (its `deliver` input, as
 *  Golem's oplog shows it), as a settler is given it (JSON), if any. */
const replyPromise = (entry) => {
  const strings = []
  const walk = (x) => { if (typeof x === "string") strings.push(x); else if (x && typeof x === "object") for (const v of Object.values(x)) walk(v) }
  walk(entry)
  for (const text of strings) {
    try {
      let w = JSON.parse(text)
      if (w?.t === "~keyed") w = JSON.parse(w.wire)
      if (w?.t === "invoke" && w.replyTo?.kind === "client") return JSON.stringify(JSON.parse(w.replyTo.id).promise)
    } catch { /* not a wire */ }
  }
  return undefined
}
/** A Golem REST POST on an agent of the main component. */
const restPost = async (component, name, sub, body) => fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(name)}${sub}`, {
  method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body)
}).then(async (r) => `${r.status} ${await r.text()}`)
let failed = false
// (ONLY: a comma-separated list of the checks to run, for a quick rerun of some)
const only = process.env.ONLY?.split(",")
const check = async (name, f) => {
  if (only !== undefined && !only.includes(name)) return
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
// (an invocation queued to it while it hangs, before it is moved: old-agent-queued-invocation-kept)
const queuedMark = `queued-${run}`
await check("old-agent-hung-recovers", async () => {
  const before = await agent(main, alarm(run + 1))
  assert.ok(before.componentRevision < before.current, `the agent was not made on an earlier revision: ${before.componentRevision}`)
  // (Golem refuses an invocation to an agent hung in a host call, 500, but queues one to an interrupted agent, and
  // resumes it: it then fails, its stuck call erring, and is moved from there)
  const interrupted = await restPost(main, alarm(run + 1), "/interrupt", {})
  assert.ok(interrupted.startsWith("200"), interrupted)
  execFileSync("golem", ["agent", "invoke", "-L", "--trigger", alarm(run + 1), "deliver", JSON.stringify(JSON.stringify({ t: "~tick", mark: queuedMark }))], { stdio: "ignore" })
  const started = Date.now()
  const got = await ring(run + 1, 100, 90000)
  assert.equal(got, '200 "rang"', `the agent hung on the old revision answered ${got} after ${Date.now() - started} ms`)
  const a = await agent(main, alarm(run + 1))
  assert.equal(a.componentRevision, a.current, `still on revision ${a.componentRevision}`)
  // (moved by a revert of its stuck call, not as an idle agent: one revert, then its update, which loaded its snapshot
  // and replayed the stuck invocation's history after it on the new code)
  const entries = await oplog(main, alarm(run + 1))
  const reverts = entries.filter((e) => e.entry.type === "Revert")
  const updated = entries.filter((e) => e.entry.type === "SuccessfulUpdate")
  assert.equal(reverts.length, 1, `reverts: ${JSON.stringify(reverts.map((e) => e.entry))}`)
  assert.equal(updated.length, 1, JSON.stringify(updated.map((e) => e.entry)))
  assert.ok(updated[0].oplogIndex > reverts[0].oplogIndex, `updated (${updated[0].oplogIndex}) before the revert (${reverts[0].oplogIndex})`)
  assert.ok(typeof updated[0].entry.snapshotAssistedDetails?.snapshotIndex === "number", `not snapshot-assisted: ${JSON.stringify(updated[0].entry).slice(0, 300)}`)
})
// an invocation queued to the hung agent before its move (here a `~tick`, which fires nothing) is not lost with the
// region the revert drops: it runs after the revert
await check("old-agent-queued-invocation-kept", async () => {
  let ran
  for (const deadline = Date.now() + 20000; Date.now() < deadline; await sleep(1000)) {
    const entries = await oplog(main, alarm(run + 1))
    const revert = entries.find((e) => e.entry.type === "Revert")
    const queued = entries.filter((e) => e.entry.type === "PendingAgentInvocation" && JSON.stringify(e.entry).includes(queuedMark))
    ran = entries.filter((e) => e.entry.type === "AgentInvocationStarted" && JSON.stringify(e.entry).includes(queuedMark))
    assert.ok(revert, "no revert")
    assert.equal(queued.length, 1, "the invocation was not queued to the hung agent")
    assert.ok(queued[0].oplogIndex > revert.entry.droppedRegion.start && queued[0].oplogIndex <= revert.entry.droppedRegion.end,
      `the queued invocation (${queued[0].oplogIndex}) is not in the region the revert dropped (${JSON.stringify(revert.entry.droppedRegion)})`)
    if (ran.length > 0) { assert.ok(ran[0].oplogIndex > revert.oplogIndex, `ran at ${ran[0].oplogIndex}, before the revert`); break }
  }
  assert.equal(ran.length, 1, "the invocation queued before the revert never ran")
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
// (before, the request went to the hung agent and waited for ever); every request gets its 503 within Golem's 60 s,
// however many come at once: four at once, then four more while the first move goes on (before, each waited for the
// moves queued before it, each 40 s, and got Golem's 502 at 60 s)
/** Golem's REST API answering each call `delay` ms late (a proxy in front of it), at a local URL. */
const slowApi = async (delay) => {
  const server = createHttpServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    await sleep(delay)
    try {
      const r = await fetch(`${api}${req.url}`, { method: req.method, headers: { authorization: req.headers.authorization ?? "", ...(req.headers["content-type"] ? { "content-type": req.headers["content-type"] } : {}) }, body: chunks.length > 0 ? Buffer.concat(chunks) : undefined })
      res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json" })
      res.end(Buffer.from(await r.arrayBuffer()))
    } catch (e) { res.writeHead(502); res.end(String(e)) }
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => { server.closeAllConnections(); server.close() } }
}
/** Make the agent `name`'s mover anew, its REST API at `url` (the router's mover for that agent: its id the hash of
 *  the agent's component and name). */
const moverAt = async (name, url) => {
  const mover = `ShemMover("${createHash("sha256").update(`${main}/${name}`).digest("hex")}")`
  const path = `${api}/v1/components/${main}/workers/${encodeURIComponent(mover)}`
  await fetch(path, { method: "DELETE", headers: { authorization: `Bearer ${token}` } })
  for (const deadline = Date.now() + 10000; Date.now() < deadline && (await fetch(path, { headers: { authorization: `Bearer ${token}` } })).status !== 404;) await sleep(250)
  execFileSync("golem", ["agent", "new", "-L", "-e", `SHEM_GOLEM_API_URL=${url}`, mover], { stdio: "ignore" })
}
const unmovable = () => {
  const started = Date.now()
  return fetch(`${base}/alarmrun/${encodeURIComponent(`arg:{"run":${run + 6}}`)}/ring`, { method: "POST", body: JSON.stringify({ millis: 100 }), signal: AbortSignal.timeout(120000) })
    .then(async (x) => ({ status: x.status, text: await x.text(), ms: Date.now() - started }), (e) => ({ status: 0, text: e.name, ms: Date.now() - started }))
}
// (its mover's REST API slow, each call answered 8 s late, within the 10 s bound: each move takes long, as one waiting
// for an agent that never takes its update does)
await check("old-agent-unmovable-503", async () => {
  const before = await agent(main, alarm(run + 6))
  assert.ok(before.componentRevision < before.current, `not on an earlier revision: ${before.componentRevision}`)
  const slow = await slowApi(8000)
  try {
    await moverAt(alarm(run + 6), slow.url)
    const got = await Promise.all([0, 0, 0, 0, 3000, 8000, 15000, 25000].map((at) => sleep(at).then(unmovable)))
    const bad = got.filter((r) => r.status !== 503 || r.ms >= 60000 || !/could not be moved/.test(r.text))
    assert.equal(bad.length, 0, `${before.status}: ${got.map((r) => `${r.status} after ${r.ms} ms${r.status === 503 ? `: ${r.text.replace(/^.*could not be moved to it: /, "").slice(0, 80)}` : `: ${r.text.slice(0, 200)}`}`).join("; ")}`)
  } finally { slow.close() }
})
// a move asked just after a failed one ended is made in full, and its mover is not deleted under it (before, each move
// had the mover deleted 2 s after it returned, so the next move was cut off, its agent possibly left interrupted)
// (its mover's REST API slow, as above, so the next move is under way when the deletion comes)
await check("old-agent-move-after-failed-move", async () => {
  const slow = await slowApi(4000)
  let first, next, third
  try {
    await moverAt(alarm(run + 6), slow.url)
    first = await unmovable()
    // (the next at once, and one more 3 s later, while the next's move goes on and the deletion comes)
    ;[next, third] = await Promise.all([unmovable(), sleep(3000).then(unmovable)])
  } finally { slow.close() }
  // (each answered 503 in time with the moves' own outcome, the same each time: not a mover's deletion)
  const why = (r) => r.text.replace(/^.*could not be moved to it: /, "")
  for (const [n, r] of [["first", first], ["next", next], ["third", third]]) {
    assert.equal(r.status, 503, `the ${n} request: ${r.status} ${r.text.slice(0, 300)} after ${r.ms} ms`)
    assert.ok(r.ms < 60000, `the ${n} request took ${r.ms} ms`)
    assert.equal(why(r), why(first), `the ${n} request did not hear the move's own outcome: ${r.text.slice(0, 300)}`)
  }
  assert.doesNotMatch(why(first), /RpcCallError|being deleted/, `the first request: ${first.text.slice(0, 300)}`)
  // (the agent left as it was found, not interrupted mid-move)
  const after = await agent(main, alarm(run + 6))
  assert.notEqual(after.status, "Interrupted", "the agent was left interrupted")
  // (one update by snapshot asked for it, however many moves: not one more for each)
  const pending = (after.updates ?? []).filter((u) => u.type === "PendingUpdate")
  assert.ok(pending.length <= 1, `updates pending: ${JSON.stringify(after.updates)}`)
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
// a settler that completes a router's promise just after the router ended (its check passed, then its owner went)
// hangs in Golem's `complete_promise`, which never returns once an ephemeral owner has ended; it is deleted all the
// same (before, it was deleted only after the completion returned, so it hung for good). The race is built: the
// settler (made with SHEM_GOLEM_TEST_SETTLE_PAUSE_MS, a test-only pause between its check and its completion) is
// given the promise of a router whose call is still open (read from the actor's oplog), and the router's caller
// goes away during the pause
await check("settler-hung-deleted", async () => {
  // (an actor of its own, made by this call, so the one call in its oplog is this one)
  const r = Date.now()
  const call = ring(r, 20000, 2500)
  let promise
  for (const deadline = Date.now() + 4000; promise === undefined && Date.now() < deadline; await sleep(200)) {
    const entries = await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(alarm(r))}/oplog?count=200&from=1`, { headers: { authorization: `Bearer ${token}` } })
      .then((x) => x.status === 200 ? x.json() : { entries: [] })
    promise = (entries.entries ?? []).filter((e) => e.entry.type === "AgentInvocationStarted").map((e) => replyPromise(e.entry)).filter((p) => p !== undefined).pop()
  }
  assert.ok(promise !== undefined, "the router's call never reached its actor")
  const settler = `ShemSettler("t5-${r}")`
  execFileSync("golem", ["agent", "new", "-L", "-e", "SHEM_GOLEM_TEST_SETTLE_PAUSE_MS=8000", settler], { stdio: "ignore" })
  execFileSync("golem", ["agent", "invoke", "-L", "--trigger", settler, "settle", JSON.stringify(promise), JSON.stringify(JSON.stringify({ t: "end", handle: "t5", exit: { _tag: "Interrupt" }, toCaller: true }))], { stdio: "ignore" })
  const gone = await call
  assert.equal(gone, "no answer: TimeoutError", `the router's call: ${gone}`)
  // (the race happened: the settler is in complete_promise, its owner gone)
  let hung = false, status = 0
  for (const deadline = Date.now() + 20000; !hung && Date.now() < deadline; await sleep(250)) {
    const x = await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(settler)}/oplog?count=200&from=1`, { headers: { authorization: `Bearer ${token}` } })
    status = x.status
    if (status !== 200) break
    const entries = (await x.json()).entries ?? []
    const start = entries.findLast((e) => e.entry.type === "Start" && e.entry.functionName === "golem::api::complete_promise")
    hung = start !== undefined && !entries.some((e) => e.oplogIndex > start.oplogIndex && e.entry.type === "End")
  }
  assert.ok(hung, `the settler never waited in complete_promise (its oplog: ${status})`)
  let left
  for (const deadline = Date.now() + 40000; Date.now() < deadline; await sleep(1000)) {
    left = await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(settler)}`, { headers: { authorization: `Bearer ${token}` } }).then((x) => x.status)
    if (left === 404) break
  }
  assert.equal(left, 404, "the hung settler was never deleted")
})
// each REST call to Golem is bounded (10 s) in Golem's JavaScript runtime: a mover whose API URL (an agent's own
// environment variable, SHEM_GOLEM_API_URL) is a port that accepts and never answers ends its move within the bound,
// with the call's failure (without the bound, `fetch` waits for ever)
await check("rest-call-bounded", async () => {
  let connected = 0
  const sockets = []
  const server = createServer((socket) => { connected++; sockets.push(socket) })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  const mover = `ShemMover("t6-${run}")`
  try {
    execFileSync("golem", ["agent", "new", "-L", "-e", `SHEM_GOLEM_API_URL=http://127.0.0.1:${server.address().port}`, mover], { stdio: "ignore" })
    const now = Date.now()
    const request = { component: main, name: alarm(run + 4), target: 999999, asked: now, until: now + 40000 }
    const started = Date.now()
    const out = await new Promise((resolve) => execFile("golem", ["agent", "invoke", "-L", mover, "move", JSON.stringify(JSON.stringify(request))], { timeout: 90000 },
      (e, stdout, stderr) => resolve(`${e ? `(${e.killed ? "killed" : e.code}) ` : ""}${stdout}${stderr}`)))
    const ms = Date.now() - started
    assert.ok(connected > 0, `the call never reached the port: ${out}`)
    assert.ok(ms < 25000, `the move took ${ms} ms: ${out.slice(-300)}`)
    assert.match(out, /reading the agent: /, out.slice(-300))
  } finally {
    for (const s of sockets) s.destroy()
    server.close()
    await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(mover)}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` } }).catch(() => {})
  }
})
process.exit(failed ? 1 : 0)
