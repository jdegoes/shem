// Agents made by an earlier revision of the Golem provider (scripts/old-revision/shem-golem.ts, from before tickets 20
// and 26): Golem keeps an agent on the revision it was made with, so such an agent kept completing a router request's
// promise (and hung for good once the request's caller had gone, ticket 26) and left a receipt interrupted by its
// attach without an end (ticket 20). The router now moves an actor's agent to the current revision before addressing
// it, one move at a time (`ShemMover`), and answers 503 for an agent it cannot move. test.sh runs `create` with the old
// revision deployed, builds, deploys and loads the current one, rolls traffic back to the old deployment, starts `long`
// (a call through the old router), waits with `long-seen` until that call is in its actor's agent, rolls forward, runs
// `move-long` at once (which moves that call's actor mid-call), and at the end runs `check`.
//   node scripts/old-agents.mjs create <run>   makes the agents (some hung, as before the fix), notes them in golem-temp
//   node scripts/old-agents.mjs long <run>     a ring of 50 s through the old router; writes its answer to golem-temp
//   node scripts/old-agents.mjs long-seen <run>   waits (at most 60 s) until that ring's invocation is in its actor's
//                                              oplog, notes whether the old router sent it, in golem-temp
//   node scripts/old-agents.mjs move-long <run>   a call to that ring's actor through the new router (moving its agent)
//   node scripts/old-agents.mjs check <run> <main component id> <other component id>   checks them on the current revision
// Prints `ok - <name>` or `not ok - <name>: ...` for each check; exits non-zero on any failure.
import { need } from "./env.mjs"
import assert from "node:assert/strict"
import { execFile, execFileSync, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { createServer as createHttpServer } from "node:http"
import { createServer } from "node:net"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { Effect, Exit, Layer, Schema } from "effect"
import { Actor, Http, Invocation, ShemProvider } from "shem"

const [mode, runText, main, otherComponent] = process.argv.slice(2)
const run = Number(runText)
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const notes = new URL(`../golem-temp/old-agents-${run}.json`, import.meta.url)
const longAnswer = new URL(`../golem-temp/old-agents-long-${run}.json`, import.meta.url)
const LONG = 50000   // (under the 60 s Golem gives a router request)
const alarm = (r) => `ShemAlarmrun("arg:{\\"run\\":${r}}")`
/** The router's mover for an agent (its id the hash of the agent's component and name), in the main component. */
const moverOf = (component, name) => `ShemMover("${createHash("sha256").update(`${component}/${name}`).digest("hex")}")`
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
/** The updates asked for an agent since `since` (a time), as its oplog shows them: an automatic update as a
 *  `PendingUpdate`, one by snapshot as a pending `ManualUpdate` invocation (then a `PendingUpdate` with its snapshot). */
const updatesAsked = (entries, since) => entries.filter((e) => Date.parse(e.entry.timestamp) >= since
  && (e.entry.type === "PendingUpdate" || (e.entry.type === "PendingAgentInvocation" && e.entry.invocation?.type === "ManualUpdate")))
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

if (mode === "create") {
  // (a) agents hung on the old revision: a call left by its caller, then ended (one for each check)
  await hang(run + 1)
  await hang(run + 3)
  await hang(run + 5)
  // (g) an agent hung on the old revision whose router has ended: a settler left so, as `watch` sees it
  await hang(run + 7)
  // (e) an idle agent, which `long` calls through the old router
  await ring(run + 4, 100, 30000)
  // (f) an agent hung on the old revision that the mover will not revert: a revert after its stuck call (here one that
  // drops its last entry, a control entry), which reverting again would undo; so it cannot be moved
  // (i) another, which old-agent-resume-retried tries to move with its resumes refused
  const comp = execFileSync("golem", ["component", "get", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  const component = JSON.parse(comp.slice(comp.indexOf("{"))).componentId
  for (const r of [run + 6, run + 8]) {
    await hang(r)
    const path = `${api}/v1/components/${component}/workers/${encodeURIComponent(alarm(r))}`
    const post = (sub, body) => fetch(`${path}${sub}`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }).then(async (x) => `${x.status} ${await x.text()}`)
    await post("/interrupt", {})
    const entries = await oplog(component, alarm(r))
    const last = entries[entries.length - 1]
    const reverted = await post("/revert", { type: "RevertToOplogIndex", lastOplogIndex: last.oplogIndex - 1 })
    if (!reverted.startsWith("200")) throw new Error(`could not revert the last entry (${last.entry.type}) of the unmovable agent: ${reverted}`)
    await post("/interrupt", {})
    await post("/resume", {})
  }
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
  // (h) another one, which old-agent-other-component-unmovable-503 cannot move
  const other2 = await fetch(`${base}/otick/${encodeURIComponent(`arg:{"run":"old2${run}"}`)}/count`, { method: "POST", body: JSON.stringify({ to: 1 }) }).then((x) => x.text())
  assert.ok(other2.includes('"result"'), other2)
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
/** The invocation of `long`'s ring (50 s) in its actor's oplog, if there: its entry and its wire. */
const longInvoke = (entries) => {
  for (const e of entries.filter((x) => x.entry.type === "AgentInvocationStarted")) {
    const strings = []
    const walk = (x) => { if (typeof x === "string") strings.push(x); else if (x && typeof x === "object") for (const v of Object.values(x)) walk(v) }
    walk(e.entry)
    for (const text of strings) {
      try {
        let w = JSON.parse(text)
        if (w?.t === "~keyed") w = JSON.parse(w.wire)
        if (w?.t === "invoke" && w.method === "ring" && w.argument?.millis === LONG) return { entry: e, wire: w }
      } catch { /* not a wire */ }
    }
  }
  return undefined
}
const longSeen = new URL(`../golem-temp/old-agents-long-seen-${run}.json`, import.meta.url)
if (mode === "long-seen") {
  // `long`'s call, in flight: its invocation started in its actor's agent, sent by a router of the old revision (whose
  // reply-to has no `endTo`: the current router's says its end goes to its inbox), looked for every 200 ms for 60 s
  const comp = execFileSync("golem", ["component", "get", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  const component = JSON.parse(comp.slice(comp.indexOf("{"))).componentId
  let found
  for (const deadline = Date.now() + 60000; found === undefined && Date.now() < deadline; await sleep(200)) {
    try { found = longInvoke(await oplog(component, alarm(run + 4))) } catch { /* not readable yet */ }
  }
  const seen = found === undefined ? { at: Date.now(), found: false } : { at: Date.now(), found: true, started: found.entry.entry.timestamp, endTo: JSON.parse(found.wire.replyTo.id).endTo ?? null }
  writeFileSync(longSeen, JSON.stringify(seen))
  console.log(JSON.stringify(seen))
  process.exit(found === undefined ? 1 : 0)
}
if (mode === "move-long") {
  const started = Date.now()
  const answer = await ring(run + 4, 100, 120000)
  console.log(`moved: ${answer} in ${Date.now() - started} ms`)
  process.exit(0)
}

// a call made through a router of the old revision, whose actor the new router moved mid-call, ends for its caller:
// the new code completes the old router's promise (by a settler), not only its inbox. Proven from the actor's oplog: the
// call's invocation came from a router of the old revision (its reply-to has no `endTo`, which the current router's
// has), seen in flight before traffic was switched forward (`long-seen`, which test.sh waits for); the agent's update
// came after that invocation started and before its 50 s timer ended; the old router answered; and the settler that
// completed its promise (one per promise, its id the promise's hash) is deleted afterwards
const checkLong = () => check("old-router-end-after-move", async () => {
  for (const deadline = Date.now() + LONG + 240000; !existsSync(longAnswer) && Date.now() < deadline;) await sleep(2000)
  assert.ok(existsSync(longAnswer), `the old router's long call never answered in ${(LONG + 240000) / 1000} s`)
  const long = JSON.parse(readFileSync(longAnswer, "utf8"))
  const seen = existsSync(longSeen) ? JSON.parse(readFileSync(longSeen, "utf8")) : undefined
  assert.ok(seen?.found === true, `the old router's call was never seen in its actor's agent before the switch forward: ${JSON.stringify(seen)}`)
  assert.equal(seen.endTo, null, `the call came through the current router (its reply-to's endTo: ${seen.endTo})`)
  const a = await agent(main, alarm(run + 4))
  assert.equal(a.componentRevision, a.current, `the agent was not moved: ${a.componentRevision}`)
  const entries = await oplog(main, alarm(run + 4))
  const call = longInvoke(entries)
  assert.ok(call !== undefined, "the call's invocation is not in its actor's oplog")
  assert.equal(JSON.parse(call.wire.replyTo.id).endTo, undefined, "the call came through the current router")
  const moved = entries.find((e) => e.entry.type === "SuccessfulUpdate")
  assert.ok(moved !== undefined && moved.oplogIndex > call.entry.oplogIndex, `not moved after the call began (${moved?.oplogIndex}, the call at ${call.entry.oplogIndex})`)
  assert.ok(Date.parse(moved.entry.timestamp) < Date.parse(call.entry.entry.timestamp) + LONG, `moved after the call's end: ${moved.entry.timestamp}`)
  assert.equal(long.answer, '200 "rang"', `the old router's call answered ${long.answer} after ${long.ended - long.started} ms`)
  const settler = `ShemSettler("${createHash("sha256").update(JSON.stringify(JSON.parse(call.wire.replyTo.id).promise)).digest("hex")}")`
  let left
  for (const deadline = Date.now() + 40000; Date.now() < deadline; await sleep(1000)) {
    left = await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(settler)}`, { headers: { authorization: `Bearer ${token}` } }).then((x) => x.status)
    if (left === 404) break
  }
  assert.equal(left, 404, `its settler ${settler} was not deleted`)
})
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
  execFileSync("golem", ["agent", "invoke", "-L", "--no-stream", "--trigger", alarm(run + 1), "deliver", JSON.stringify(JSON.stringify({ t: "~tick", mark: queuedMark }))], { stdio: "ignore", timeout: 60_000, killSignal: "SIGKILL" })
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
  // (the caller goes once the move is under way, its mover made, not after a fixed 300 ms: on a busy server Golem had
  // not yet run the router's request by then, so its caller went before any move began, nothing moved the agent, and
  // the check failed on an agent left interrupted, which is what the next request is for)
  const gone = new AbortController()
  const asked = fetch(`${base}/alarmrun/${encodeURIComponent(`arg:{"run":${run + 5}}`)}/ring`, { method: "POST", body: JSON.stringify({ millis: 100 }), signal: gone.signal }).then((x) => x.text(), () => undefined)
  const mover = moverOf(main, alarm(run + 5))
  let moving = false
  // (made, or already done with: the agent moved on)
  for (const deadline = Date.now() + 60000; !moving && Date.now() < deadline; await sleep(100)) {
    const now = await agent(main, alarm(run + 5))
    moving = (await agent(main, mover)).status !== undefined || now.status !== "Interrupted"
  }
  gone.abort()
  await asked
  assert.ok(moving, `the request's router made no mover (${mover}) within Golem's 60 s for the request`)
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
// however many come at once: forty at once, then ten more over 35 s while the first move goes on (before, each waited
// for the moves queued before it, each 40 s, and got Golem's 502 at 60 s)
/** Golem's REST API behind a proxy, at a local URL, as `cfg` says: each call answered `delay` ms late, and the next
 *  `failResumes` calls to `/resume` of the agent `resumesOf` refused (500). One proxy for each mover (a mover keeps
 *  the URL it was made with), made to pass everything through, and closed, only once that mover has deleted itself (it
 *  may have a call scheduled still). */
const proxyApi = async () => {
  const cfg = { delay: 0, failResumes: 0, resumesOf: "", refused: 0 }
  const server = createHttpServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    if (cfg.failResumes > 0 && /\/resume$/.test(req.url) && decodeURIComponent(req.url).includes(`/workers/${cfg.resumesOf}/`)) { cfg.failResumes--; cfg.refused++; res.writeHead(500); res.end("refused by the test's proxy"); return }
    await sleep(cfg.delay)
    try {
      const r = await fetch(`${api}${req.url}`, { method: req.method, headers: { authorization: req.headers.authorization ?? "", ...(req.headers["content-type"] ? { "content-type": req.headers["content-type"] } : {}) }, body: chunks.length > 0 ? Buffer.concat(chunks) : undefined })
      res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json" })
      res.end(Buffer.from(await r.arrayBuffer()))
    } catch (e) { res.writeHead(502); res.end(String(e)) }
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, cfg, close: () => { server.closeAllConnections(); server.close() } }
}
/** Make the agent `name`'s mover (none made yet), its REST API at `url`. */
const moverAt = (component, name, url) => {
  execFileSync("golem", ["agent", "new", "-L", "-e", `SHEM_GOLEM_API_URL=${url}`, moverOf(component, name)], { stdio: "ignore" })
}
/** Whether an agent of the main component is gone, within `ms`. */
const goneWithin = async (name, ms) => {
  let status
  for (const deadline = Date.now() + ms; Date.now() < deadline; await sleep(1000)) {
    status = await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(name)}`, { headers: { authorization: `Bearer ${token}` } }).then((x) => x.status)
    if (status === 404) return true
  }
  return status
}
const timed = (url, body) => {
  const started = Date.now()
  return fetch(url, { method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(120000) })
    .then(async (x) => ({ status: x.status, text: await x.text(), ms: Date.now() - started }), (e) => ({ status: 0, text: e.name, ms: Date.now() - started }))
}
const unmovable = () => timed(`${base}/alarmrun/${encodeURIComponent(`arg:{"run":${run + 6}}`)}/ring`, { millis: 100 })
/** Whether a 503 carries `Unavailable` as Http.provider reads it: the actor not moved, the call not run (ticket 13). */
const notMoved = (text) => { try { const u = JSON.parse(text).unavailable; return u?.reason?._tag === "NotMoved" && u.ran === false && u.kind === "actor" } catch { return false } }
/** Fifty requests: forty at once, then ten more over 35 s; what is wrong with their answers (each must be 503, within
 *  60 s, saying why the agent could not be moved, and carrying `Unavailable`), if anything. */
const fifty = async (request) => {
  const got = await Promise.all([...Array(40).fill(0), 3000, 6000, 9000, 12000, 15000, 18000, 21000, 25000, 30000, 35000].map((at) => sleep(at).then(request)))
  const bad = got.filter((r) => r.status !== 503 || r.ms >= 60000 || !/could not be moved/.test(r.text) || !notMoved(r.text))
  const slowest = Math.max(...got.map((r) => r.ms))
  // (a wrong answer's text whole: one cut at 120 characters hid why a REST call failed)
  return { bad: bad.map((r) => `${r.status} after ${r.ms} ms: ${/could not be moved/.test(r.text) ? r.text.replace(/^.*could not be moved to it: /, "").slice(0, 120) : r.text}`), slowest }
}
const proxy = await proxyApi()
const mover6 = moverOf(main, alarm(run + 6))
/** Pass everything through `p`, wait (at most 90 s) until `mover` has deleted itself, and close `p`. */
const retired = async (p, mover) => {
  Object.assign(p.cfg, { delay: 0, failResumes: 0 })
  const gone = await goneWithin(mover, 90000)
  p.close()
  assert.equal(gone, true, `${mover} is left (${gone})`)
}
// (its mover's REST API slow, each call answered 8 s late, within the 10 s bound: each move takes long, as one waiting
// for an agent that never takes its update does)
await check("old-agent-unmovable-503", async () => {
  const before = await agent(main, alarm(run + 6))
  assert.ok(before.componentRevision < before.current, `not on an earlier revision: ${before.componentRevision}`)
  proxy.cfg.delay = 8000
  moverAt(main, alarm(run + 6), proxy.url)
  const { bad, slowest } = await fifty(unmovable)
  assert.equal(bad.length, 0, `${before.status}: ${bad.length} of 50 wrong: ${bad.slice(0, 5).join("; ")}`)
  console.log(`# old-agent-unmovable-503: 50 requests, all 503, the slowest in ${slowest} ms`)
})
// (the mover, its REST API passing everything now, deletes itself once its moves are done: none left to the final
// sweep, and no move under way when the next check begins)
await check("old-agent-unmovable-mover-deleted", async () => {
  proxy.cfg.delay = 0
  const gone = await goneWithin(mover6, 90000)
  assert.equal(gone, true, `${mover6} is left (${gone})`)
})
const proxy6 = await proxyApi()
// a move asked just after a failed one ended is made in full, and its mover is not deleted under it (before, each move
// had the mover deleted 2 s after it returned, so the next move was cut off, its agent possibly left interrupted)
// (a new mover, its REST API slow, as above, so the next move is under way when the deletion comes)
await check("old-agent-move-after-failed-move", async () => {
  proxy6.cfg.delay = 4000
  moverAt(main, alarm(run + 6), proxy6.url)
  const since = Date.now()
  const first = await unmovable()
  // (the next at once, and one more 3 s later, while the next's move goes on and the deletion comes)
  const [next, third] = await Promise.all([unmovable(), sleep(3000).then(unmovable)])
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
  // (no update asked for it by these moves: an update by snapshot is asked only of an idle agent, an automatic one only
  // after a revert, and this one has neither. Its oplog shows each asked: an automatic update as a `PendingUpdate`,
  // one by snapshot as a pending `ManualUpdate` invocation; old-agent-caller-gone-then-end shows the latter is seen)
  const asked = updatesAsked(await oplog(main, alarm(run + 6)), since)
  assert.equal(asked.length, 0, `updates asked: ${asked.map((e) => `${e.oplogIndex} ${e.entry.type}`).join(", ")}`)
  await retired(proxy6, mover6)
})
// a move that interrupted the agent and could not resume it (Golem's REST API refusing the resume) leaves it to the
// mover, which resumes it by a scheduled invocation of its own (before, the one resume's failure was ignored and the
// agent left interrupted for good). Here an agent the move interrupts, finds it cannot move (hung, with a revert after
// its stuck call, as above), and must resume, the first two resumes refused: the move's own, and its last call's. (A
// hung agent that is reverted and updated is resumed by Golem's update itself, so a refused resume leaves it running.)
await check("old-agent-resume-retried", async () => {
  const before = await agent(main, alarm(run + 8))
  assert.ok(before.componentRevision < before.current, `not on an earlier revision: ${before.componentRevision}`)
  assert.notEqual(before.status, "Interrupted", "the agent was interrupted before the move")
  const proxy8 = await proxyApi()
  Object.assign(proxy8.cfg, { failResumes: 2, resumesOf: alarm(run + 8) })
  moverAt(main, alarm(run + 8), proxy8.url)
  try {
    const got = await timed(`${base}/alarmrun/${encodeURIComponent(`arg:{"run":${run + 8}}`)}/ring`, { millis: 100 })
    assert.ok(got.status === 503 && got.ms < 60000 && /resuming it: 500/.test(got.text), `${got.status} after ${got.ms} ms: ${got.text.slice(0, 300)}`)
    assert.equal(proxy8.cfg.refused, 2, `resumes refused: ${proxy8.cfg.refused}`)
    // (interrupted by the move; resumed by its mover's own `resume`, scheduled 2 s on)
    let a
    for (const deadline = Date.now() + 30000; Date.now() < deadline; await sleep(1000)) {
      a = await agent(main, alarm(run + 8))
      if (a.status !== "Interrupted") break
    }
    assert.notEqual(a.status, "Interrupted", "the agent was left interrupted")
    const resumed = (await oplog(main, alarm(run + 8))).filter((e) => e.entry.type === "Resumed" && Date.parse(e.entry.timestamp) >= Date.now() - 60000)
    assert.ok(resumed.length >= 1, "no resume in the agent's oplog")
  } finally { await retired(proxy8, moverOf(main, alarm(run + 8))) }
})
// another component's agent that cannot be moved, here its mover's REST API never answering in time (each call 12 s
// late, past the 10 s bound), is answered 503 within 60 s too, however many come: the router reads that component's
// revision inside the request's 40 s (bounded REST calls; before, an unbounded call to that component's reaper came
// first, outside the budget, and while that component's code loaded a request got Golem's 502 at 60 s)
await check("old-agent-other-component-unmovable-503", async () => {
  const name = `ShemOtick("arg:{\\"run\\":\\"old2${run}\\"}")`
  const before = await agent(otherComponent, name)
  assert.ok(before.componentRevision < before.current, `not on an earlier revision: ${before.componentRevision}`)
  const proxyO = await proxyApi()
  proxyO.cfg.delay = 12000
  moverAt(otherComponent, name, proxyO.url)
  try {
    const { bad, slowest } = await fifty(() => timed(`${base}/otick/${encodeURIComponent(`arg:{"run":"old2${run}"}`)}/count`, { to: 1 }))
    assert.equal(bad.length, 0, `${bad.length} of 50 wrong: ${bad.slice(0, 5).join("; ")}`)
    console.log(`# old-agent-other-component-unmovable-503: 50 requests, all 503, the slowest in ${slowest} ms`)
  } finally { await retired(proxyO, moverOf(otherComponent, name)) }
})
proxy.close()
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
  // (moved as an idle agent: one update by snapshot asked, seen as old-agent-move-after-failed-move looks for one)
  const manual = updatesAsked(await oplog(main, alarm(run + 2)), 0).filter((e) => e.entry.type === "PendingAgentInvocation")
  assert.equal(manual.length, 1, `updates by snapshot asked: ${manual.length}`)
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
// a settler is looked at by a reaper (`watch`, scheduled before it completes) until it can be deleted: once it is
// done, or once the router whose promise it completes has ended, when a completion under way never returns (Golem's
// `complete_promise` on an ephemeral owner that has ended); never while it is busy and that router still waits (before,
// it was deleted ten seconds after it started, done or not, so a slow one could be deleted before it completed; and
// the race was built with a pause read from a test-only variable in the provider). `watch` is given an agent and the
// router whose promise it would complete:
//   settler-watch-hung-deleted: an agent of the old revision left in `complete_promise` by a router that has ended
//     (made by `create`, as a settler that lost the race is left) is deleted at the first look;
//   settler-watch-busy-kept: a function's worker running a 9 s call for a router that still waits (through the router,
//     its promise read from the worker's oplog) is not deleted while the call goes on: the call ends with every
//     element; once done, a later look deletes it
//   settler-watch-unread-router-kept: the same, `watch` given a router whose metadata cannot be read (its component
//     one Golem does not have, so the read fails): such a router may still wait, so the worker is kept, and the call
//     ends with every element (before, a failed read counted as the router having ended, and the busy agent was
//     deleted). A read that succeeds with no agent (an agent id of a known component that names none) is a router that
//     has ended, and the worker is deleted, as it must be
/** `watch` invoked on a reaper of the main component, at once: `name` looked at for the router `owner` (its agent id). */
const watchNow = (name, owner, look = 0) => {
  // (the reaper deletes itself as `watch`'s last step, so the CLI, fetching its result, can be refused: "Worker is being
  // deleted", after printing FINISHED or before. Either way `watch` ran to its end: nothing else deletes this phantom)
  const r = spawnSync("golem", ["agent", "invoke", "-L", "ShemReaper()", "watch", JSON.stringify(name), JSON.stringify(JSON.stringify(owner)), String(look)], { encoding: "utf8", timeout: 60000 })
  const said = r.stdout + r.stderr
  if (!/FINISHED +watch/.test(said) && !(/STARTED +watch/.test(said) && /Worker is being deleted/.test(said)))
    throw new Error(`watch did not finish: ${said.slice(-400)}`)
}
/** The promise an invocation's reply-to carries, in an oplog's `AgentInvocationStarted` entries (an actor's `invoke`, or
 *  a worker's `call`), the last one: parsed, its bigints tagged. */
const lastReplyPromise = (entries) => {
  let found
  for (const e of entries.filter((x) => x.entry.type === "AgentInvocationStarted")) {
    const strings = []
    const walk = (x) => { if (typeof x === "string") strings.push(x); else if (x && typeof x === "object") for (const v of Object.values(x)) walk(v) }
    walk(e.entry)
    for (const text of strings) {
      try {
        let w = JSON.parse(text)
        if (w?.t === "~keyed") w = JSON.parse(w.wire)
        if ((w?.t === "invoke" || w?.t === "call") && w.replyTo?.kind === "client") found = JSON.parse(w.replyTo.id).promise
      } catch { /* not a wire */ }
    }
  }
  return found
}
await check("settler-watch-hung-deleted", async () => {
  const name = alarm(run + 7)
  const entries = await oplog(main, name)
  const start = entries.findLast((e) => e.entry.type === "Start" && e.entry.functionName === "golem::api::complete_promise")
  assert.ok(start !== undefined && !entries.some((e) => e.oplogIndex > start.oplogIndex && (e.entry.type === "End" || e.entry.type === "Cancelled")), "the agent is not left in complete_promise")
  const promise = lastReplyPromise(entries)
  assert.ok(promise !== undefined, "no router's promise in its oplog")
  watchNow(name, promise.agentId)
  const gone = await goneWithin(name, 20000)
  assert.equal(gone, true, `the agent left in complete_promise was not deleted (${gone})`)
})
/** A 9 s streaming call through the router whose worker `watch` looks at mid-call, for the router `owner(promise)` (the
 *  router's agent id from the worker's oplog given): the call must end with every element. */
const watchedBusy = async (owner) => {
  const r = fetch(`${base}/fn/paced`, { method: "POST", body: JSON.stringify({ n: 6, wait: 1500 }), signal: AbortSignal.timeout(60000) })
  const res = await r
  const reader = res.body.pipeThrough(new TextDecoderStream()).getReader()
  const lines = []
  let rest = "", watched = false, watchMs
  const began = Date.now()
  while (true) {
    const { done, value } = await reader.read().catch((e) => {
      throw new Error(`${e?.message ?? e} after ${Date.now() - began} ms (watch took ${watchMs} ms): ${JSON.stringify(lines)}`)
    })
    if (done) break
    const parts = (rest + value).split("\n")
    rest = parts.pop()
    for (const p of parts) if (p !== "") lines.push(JSON.parse(p))
    if (!watched && lines.length >= 2) {
      watched = true
      const worker = lines[0].element
      const promise = lastReplyPromise(await oplog(main, worker))
      assert.ok(promise !== undefined, "no router's promise in the worker's oplog")
      const w = Date.now()
      watchNow(worker, owner(promise.agentId))
      watchMs = Date.now() - w
    }
  }
  const elements = lines.filter((l) => Object.hasOwn(l, "element")).map((l) => l.element)
  assert.ok(watched, `the call never began: ${JSON.stringify(lines)}`)
  assert.equal(elements.slice(1).join(","), "1,2,3,4,5,6", `the watched worker's call was cut off: ${JSON.stringify(lines)}`)
  assert.equal(lines[lines.length - 1].result, "done 6", JSON.stringify(lines))
}
await check("settler-watch-busy-kept", () => watchedBusy((router) => router))
await check("settler-watch-unread-router-kept", () => watchedBusy((router) => ({ ...router, componentId: { uuid: { highBits: { $bigint: "1" }, lowBits: { $bigint: "2" } } } })))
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
// each mover the checks above used deletes itself once it has had no move for two seconds (its `retire`): none is
// left, here, before the run's final sweep (which would hide one)
await check("movers-deleted", async () => {
  const moved = [[main, alarm(run + 1)], [main, alarm(run + 2)], [main, alarm(run + 3)], [main, alarm(run + 4)], [main, alarm(run + 5)], [main, alarm(run + 6)], [main, alarm(run + 8)],
    [otherComponent, `ShemOtick("arg:{\\"run\\":\\"old${run}\\"}")`]]
  const left = []
  for (const [component, name] of moved) {
    const gone = await goneWithin(moverOf(component, name), 30000)
    if (gone !== true) left.push(`${name}'s mover (${gone})`)
  }
  assert.equal(left.length, 0, `movers left: ${left.join(", ")}`)
})
process.exit(failed ? 1 : 0)
