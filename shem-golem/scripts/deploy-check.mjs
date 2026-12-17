// A deploy through scripts/deploy.mjs (`npm run deploy`), with both components given a new revision without a new
// build (a probe variable in golem.yaml's component env, put back after the deploy). Three streams run from before the
// deploy until `TAIL` after it returns, each sending every `EVERY`:
//   - router: a call through Shem's router to one of eight actors of one component or the other, made before the deploy
//     (so moved to the new revision after it, as a user's agents are). Every request through the router creates one
//     agent, its own ephemeral one; its call is answered through one of the router component's pool inboxes, made by the
//     deploy (`pool`, src/shem-golem.ts), not on its path;
//   - probe: a request to `DeployProbe` (src/deploy-probe.ts), an ephemeral agent through the same gateway whose method
//     runs no Shem code; it is in the main component, so its creation loads Shem's module as a router's does: it shows
//     when Golem holds creations, and the router requests are held to Golem's own server log, not to it;
//   - existing: `exists` invoked on two actors' agents of their own, made before the deploy, through `golem agent
//     invoke` (no agent created);
//   - twin: beside each router request and each probe, sent at the same moment, a request through the same gateway to
//     `DeployTwin` (src/deploy-twin.ts), a durable agent made before the deploy whose method runs no Shem code: it
//     creates no agent, so Golem's hold of creations does not hold it, and how much longer than the twins' median
//     before the deploy it takes is the lag the request beside it suffered from the machine and the gateway.
// Golem holds agent creation while it compiles an uploaded revision or loads one, once its executor's component cache is
// full (up to 31.1 s measured: README, Deploy), so a router request can wait that long whatever Shem does. The checks
// hold Shem to Golem's own hold:
//   deploy-router-within-golem-hold: every request answered (200, its answer), and each router request (sent before
//     the deploy, during it or after) received by its router agent (its creation, Golem's) within FREE of its send, or
//     else proven Golem's wait from Golem's own DEBUG server log: Golem's receipt of the request, then one creation of
//     that router agent for it (by its id, which its trace carries, and the request's path, which the creation's spans
//     carry), then the router agent's pickup of the request's invocation; what is left of the wait held to FREE, on the
//     revision then current;
//   deploy-router-shem-strict: each router request to an actor that exists, whenever it was sent, answered within
//     SHEM of its router's receipt of it (Shem's part, from its trace), its actor's move, if any, apart: no inbox or other
//     helper is made on its path (a call's own inbox, made per call before the pool inboxes, was held as long as the
//     router: README, Deploy); one over SHEM passes only on Golem's own record of the rest, the time an agent on its
//     path (its actor's, its pool inbox) had an invocation queued and ran none (scripts/golem-pauses.mjs), what is left
//     held to SHEM;
//   deploy-router-pooled: each of those answered through a pool inbox;
//   deploy-nothing-held-after: each router request and probe sent after the deploy returned answered within the
//     reference, the most a router request during the deploy that Golem did not hold took less LAG_FACTOR times its
//     twin's lag, plus LAG_FACTOR times its own twin's lag: no request waits for a load after it;
//   deploy-existing-unheld: each `exists` answered within EXISTING, during the deploy too;
//   deploy-loads: it returns with each component's new revision loaded, so the first requests after it, to an actor of
//     each component, answer within Golem's 60 s (here, given 60 s).
//   deploy-loaded-before-current: the deploy loaded every changed component's new revision before its deployment became
//     current (held, scripts/deploy.mjs step 0), and so never switched back: no request could get an agent, a router's
//     included, on a revision not yet loaded.
//   deploy-fails-forward, deploy-rest-bounded, deploy-signal-during-deploy, deploy-signal-when-current,
//   deploy-forward-before-delete: a deploy (another probe value) that cannot load before its deployment and fails after
//     switching back (Golem's REST API, behind a proxy, refusing the deployment's agent types, or never answering them),
//     that is sent SIGTERM the moment it has switched back (the load before the deployment refused) or the moment its
//     deployment is current, or whose mover deletion never answers, still switches traffic forward to the new
//     deployment, before it deletes its throwaway movers, and exits within its bounds; and leaves no throwaway mover
//     behind (the last, after it has said which it left, deleted by the check).
//   deploy-signal-while-loading, deploy-signal-in-golem-deploy: SIGTERM while a mover loads a staged revision, or while
//     `golem deploy` runs, before anything is current: the script stops it and exits within its bound, the earlier
//     deployment still current, no mover left.
//   deploy-signal-held-call-sent, deploy-signal-mover-made: SIGTERM while the held call is on its way to Golem (sent on
//     by the test's proxy after the script stopped watching): the script says which deployment is then current; and
//     while a mover's creation is on its way (sent on 3 s later): the mover is made and then deleted, none left. A
//     signal's bound (STOPPED) runs from the signal, or from the answer to a mover's creation already asked for, and
//     the time Golem's server log shows it creating or deleting one of the deploy's movers is taken off it (Golem took
//     9,914 ms to delete a mover whose creation its compilation held: evidence/deploy/).
//   deploy-mover-creation-held: each mover's creation held 35 s (past a REST call's 30 s) by the test's proxy, as Golem
//     holds a creation while it compiles a revision: the deploy still loads every new revision before its deployment.
//   deploy-pool-current, deploy-pool-history-bounded, deploy-pool-calls-nothing: after the deploy, the 16 pool inboxes
//     run the deployed revision, each one's oplog ends in a snapshot taken after its last invocation, and none of their
//     invocations since the deploy began called another agent or scheduled anything.
//   deploy-senders-current: the 16 senders, through which every wire to an actor goes, run the deployed revision, each
//     with a snapshot after its last invocation.
//   deploy-disconnect-interrupted, deploy-disconnect-slot-unheld: a fourth stream, once a second, a router request to
//     a method that never answers, its caller gone after DROPPED: each invocation is interrupted, and the router
//     requests whose calls share a pool inbox with a gone caller, after it went, keep within SHEM of Shem's part.
//   deploy-disconnect-prompt: each of those invocations' end wire within PROMPT of Golem's logged interrupt of its
//     router (`interrupt_worker`, which Golem's HTTP session makes its cleanup timeout, 2 s, after the caller went:
//     README, Disconnects), plus LAG_FACTOR times the machine's lag then, measured in the same run (`lagIn`).
// DEPLOY=<script> deploys with another script instead (for example an earlier scripts/deploy.mjs), and PLAIN=1 with
// `golem deploy` alone, to show requests waiting for the load. SHEM_GOLEM_HTTP (required, as SHEM_GOLEM_API_URL is: scripts/env.mjs),
// SHEM_GOLEM_API_URL and SHEM_GOLEM_DEPLOY_ARGS (default -L) point it at another server. SHEM_GOLEM_SERVER_LOG names
// Golem's server log (by default, the file the process listening on the REST API's port writes its output to, found
// with lsof: `golem server run > <file> 2>&1`); a late router request fails if it cannot be read. The streams' results,
// each router agent's creation as logged among them, are written to golem-temp/deploy-check-<probe>.json.
import { need } from "./env.mjs"
import { execFile, execFileSync, spawn } from "node:child_process"
import { closeSync, mkdirSync, openSync, readFileSync, readSync, renameSync, statSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { covered, golemShare, hostCalls, loggedPauses, queuedGaps } from "./golem-pauses.mjs"
import { agentOf, forEachRecord, pauseReader, uriOf } from "./golem-log.mjs"

// (anything this check did not expect fails it, said with where: a request that timed out while it set its actors up
// ended it with Node's bare "TimeoutError" and no line of its own, 2026-12-14, on a server that had stopped answering)
// (`phase`: what it was doing, as an abort's TimeoutError has no line of this script in its stack)
let phase = "starting"
const unexpected = (e) => {
  const at = String(e?.stack ?? "").split("\n").find((l) => l.includes("deploy-check.mjs"))?.trim()
  console.log(`not ok - deploy-check: ${phase}: ${String(e?.message ?? e).split("\n")[0]} (${e?.name ?? "error"}${at === undefined ? "" : `, ${at}`})`)
  // (golem.yaml put back, if this check had read it: it is patched while the deploy runs)
  try { writeYaml(yaml) } catch { /* not read yet */ }
  process.exit(1)
}
process.on("uncaughtException", unexpected)
process.on("unhandledRejection", unexpected)

const http = need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")
const base = `${http}/shem`
const where = (process.env.SHEM_GOLEM_DEPLOY_ARGS ?? "-L").split(" ").filter(Boolean)
// The figures below are recomputed from the kept checks in evidence/ (its README names the script for each).
// SHEM: Shem's part of each router request to an existing actor, its router's receipt to its answer's end, its
// actor's move apart. Measured (2026-12-12) with the pool inboxes: at most 3,277 ms in 18 of 19 kept checks (4,119
// such requests, evidence/scripts/shem-part.cjs); in the nineteenth, 9.8 s to 15.3 s for seven requests to one actor
// whose invocation Golem paused for 14.2 s between two host calls (README, Pool inboxes), which this check fails on;
// before the pool, up to 17.7 s (a call's own inbox, held with the router agents). 5 s is 3,277 ms and half again.
// Later (2026-12-13) it reached 4,552 ms, the actor's invocations waiting for the creation of a waker per wake-up, and
// 3,605 ms, the router reading the deployment through Golem's REST API in the switch window: each actor's wakers are
// now kept; the REST read stays, on the path of an actor's first request after a deploy (README, Pool inboxes: the
// pool inboxes' revision would move an actor ahead of its deployment across a rollback; the checks of this code and
// their maximum in evidence/README.md).
// PROMPT: an end wire after Golem's interrupt of its router: 30 ms to 416 ms in a deploy (deploy-check-1797187728597),
// 37 ms to 90 ms outside one (scripts/interrupt-prompt.mjs); 1 s is over twice the most. Those times are a server's on
// a machine running nothing else; on a shared machine the same path is slower by whatever slows the machine, so each
// end wire is allowed PROMPT plus LAG_FACTOR times the lag measured beside it in the same run (`lagIn`): how much
// longer than their median the `existing` invocations took that overlap its wait (one Golem round trip each, the
// CLI's start included, sent every EVERY on two agents, so its wait always has some beside it). LAG_FACTOR is 2: from
// Golem's interrupt to the end wire are two Golem round trips one after the other (the pool watcher's read of the
// router's status, then its end wire to the pool inbox), each slowed at least as one `existing` invocation is. A
// stall of Shem's own, the machine otherwise answering, leaves the `existing` invocations at their median and the
// bound at PROMPT, so it still fails. (Measured: a run with Spotlight indexing, load 60, 2026-12-15,
// deploy-check-1797362384855: `existing` median 63 ms, up to 837 ms over it, an end wire 1,126 ms after the interrupt
// not proven Golem's.) Without the watch's look at the
// routers, 3,311 ms to 3,403 ms (evidence/watch/interrupt-prompt.txt); looking at every router in turn, one host call
// each (300 ms to 850 ms each in a deploy), 3,545 ms (deploy-check-1797189110404): the watch now looks only at routers
// that have stopped polling, the stalest first.
// EXISTING: an invocation of an existing agent through `golem agent invoke`, the CLI's own start included. Measured: at
// most 560 ms over 7,169 invocations in the kept checks (evidence/scripts/receipts.cjs); 1.5 s is that more than twice
// over, still far under a hold.
// FREE: a router agent's creation is Golem's, and Golem releases the creations it holds in batches, not in the order
// asked, and not always with the probes held beside it: router #86 of check 1797073701519 on the main server, sent at
// +11.93 s, was received at +27.06 s, while the probe sent with it, and 87 others, were answered from +19.9 s to +21.0 s;
// Golem logged its router agent's `create_worker` as taking 15,067 ms (evidence/scripts/time-matched.cjs). So a request
// received over FREE (3 s) after its send passes only on Golem's own record of that wait, its DEBUG server log (npm test
// runs its server so, scripts/golem-server.mjs), which logs each HTTP request's receipt ("Begin http request handling",
// its path), the creation of the router agent it asked for (`create_worker`, the agent and the path in its spans), and
// the router agent's pickup of each invocation from its queue (`invocation_queue_pickup`, the agent and the invocation's
// key in its span): from the receipt to the pickup, the request is Golem's, the router running nothing of it (`golemsWait`
// below). What is left of the wait, held to FREE as any request's, is the client's (its send to Golem's receipt) and the
// router's start (from the pickup to its receipt of the request), and the router must be on the revision current when
// Golem began its creation (a router Golem made on a revision not yet loaded, router #32 of two test runs in the deploy's
// switch window, before scripts/deploy.mjs held the deployment until its revisions were loaded, fails: README, Deploy).
// Without the log, or a match, it fails. FREE is where that proof starts to be asked for, not a bound on Shem: receipts
// within it came at most 2,977 ms after their send in the 22 kept checks with traced routers
// (evidence/scripts/receipts.cjs), some of them a hold Golem released within 3 s. Before, at Golem's default log level,
// the proof was the creation alone, held to fixed margins around the send and the receipt (60 ms and 1.25 s); a creation
// Golem began 73 ms after the send failed it (deploy-check-1797205646371): what that margin measured, Golem's DEBUG log
// shows (README, Deploy).
// TAIL: how long the streams go on after the deploy returns: 4 s, longer than the 3,277 ms that Shem's part took at
// most, so requests sent in it are answered within it and a request held for a load after the deploy shows (with `golem
// deploy` alone, PLAIN=1, requests sent in the first second after it waited 5.2 s to 37.3 s on the second server).
const SHEM = 5000, EXISTING = 1500, EVERY = 200, FREE = 3000, TAIL = 4000, DROPPED = 1500, PROMPT = 1000, LAG_FACTOR = 2
const yaml = readFileSync("golem.yaml", "utf8")
/** golem.yaml written whole at once (a new file renamed over it): the `golem` commands this check runs meanwhile read
 *  it, and one that read it while it was being rewritten in place found it empty ("Application name not found", an
 *  `existing` invocation 28 ms before a deploy, on a busy machine, 2026-12-14). */
const writeYaml = (text) => { writeFileSync(`golem.yaml.${process.pid}.tmp`, text); renameSync(`golem.yaml.${process.pid}.tmp`, "golem.yaml") }
const probe = Date.now()
const patched = yaml.replace(/(\n {6}SHEM_GOLEM_API_TOKEN: [^\n]+)/g, `$1\n      SHEM_GOLEM_DEPLOY_PROBE: "${probe}"`)
if (patched.split("SHEM_GOLEM_DEPLOY_PROBE").length !== 3) { console.log("not ok - deploy-loads: golem.yaml has no env of both components to put the probe in"); process.exit(1) }

const POOL = 8
const actorOf = (i, k) => i % 2 === 0
  ? { path: `alarmrun/${encodeURIComponent(`arg:{"run":${probe * 1000 + k}}`)}/ring`, body: { millis: 100 }, agent: `ShemAlarmrun(${JSON.stringify(`arg:{"run":${probe * 1000 + k}}`)})` }
  : { path: `otick/${encodeURIComponent(`arg:{"run":"d${probe}-${k}"}`)}/count`, body: { to: 1 }, agent: `ShemOtick(${JSON.stringify(`arg:{"run":"d${probe}-${k}"}`)})` }
// (a router request's trace, when the component runs with SHEM_GOLEM_TRACE=1, as golem.yaml has it: its steps, from the
// router's receipt of it, `t0` on the same clock; see `traced` in src/shem-golem.ts)
const timed = (kind, i, t, p, ok) => p.then(async (x) => {
  const headersAt = Date.now(), text = await x.text(), trace = x.headers.get("x-shem-trace")
  return { kind, i, at: t, status: x.status, ok: ok(x.status, text), text: text.slice(0, x.status === 500 ? 1500 : 200), ms: Date.now() - t, headersAt, ...(trace ? { trace: JSON.parse(trace), t0: Number(x.headers.get("x-shem-trace-t0")), agent: x.headers.get("x-shem-trace-agent") ?? undefined } : {}) }
})
  .catch((e) => ({ kind, i, at: t, status: 0, ok: false, text: String(e), ms: Date.now() - t }))
// (a slow router request's trail, for its account if it fails: each router request carries its own idempotency key,
// which its actor's invocation carries; once one has waited 6 s, and every 4 s after while it waits, the tail of its
// actor's oplog is read (to find the handle of its call), and its call's inbox's metadata and oplog, the last read of
// each kept, since a call's helpers are deleted two seconds after it ends. The reads are made one at a time, 250 ms
// apart, so as not to load the server: a first version, which read every slow request's whole actor oplog every 2 s
// at once, lengthened the release of the requests Golem held by about 3 s)
const trailApi = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const trailAuth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const idOf = (name) => { const o = execFileSync("golem", ["component", "get", ...where, name, "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(o.slice(o.indexOf("{"))).componentId }
const trailIds = { main: idOf("shemgolem:effect-main"), other: idOf("shemgolem:effect-other") }
// (an oplog entry's body; Golem leaves out one over a size, giving only its type, time and size)
const entryOf = (e) => e.entry ?? { type: e.entryType, timestamp: e.timestamp, omitted: e.size }
const stringsIn = (x, out = []) => { if (typeof x === "string") out.push(x); else if (x && typeof x === "object") for (const v of Object.values(x)) stringsIn(v, out); return out }
const restJson = (path) => fetch(`${trailApi}/v1/${path}`, { headers: trailAuth, signal: AbortSignal.timeout(10_000) }).then((r) => r.status === 200 ? r.json() : undefined, () => undefined)
// (an agent's whole oplog, each entry's time, type and host function; read once per agent)
const oplogOf = async (comp, agent) => {
  const entries = []
  for (let from = 1; ;) {
    const j = await restJson(`components/${comp}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${from}`)
    if (j === undefined || j.entries.length === 0) break
    entries.push(...j.entries.map((e) => ({ t: entryOf(e).timestamp, type: entryOf(e).type, fn: entryOf(e).functionName })))
    if (!j.next) break
    from = j.next.nextOplogIndex
  }
  return entries
}
const oplogs = new Map()
const cachedOplog = async (comp, agent) => oplogs.get(agent) ?? (oplogs.set(agent, await oplogOf(comp, agent)), oplogs.get(agent))
/** One page of an agent's oplog from `from`, each entry with its strings (undefined: not read, the agent gone). */
const oplogPage = async (comp, agent, from) => (await restJson(`components/${comp}/workers/${encodeURIComponent(agent)}/oplog?count=100&from=${from}`))?.entries
  .map((e) => ({ i: e.oplogIndex, t: entryOf(e).timestamp, type: entryOf(e).type, method: entryOf(e).methodName ?? entryOf(e).functionName, input: stringsIn(entryOf(e).invocation ?? entryOf(e).request ?? entryOf(e).response ?? "").join(" ").slice(0, 600) }))
const trails = {}
let trailLane = Promise.resolve()
const following = []
const follow = (i, a, t, done) => following.push((async () => {
  await new Promise((r) => setTimeout(r, 6000))
  while (!done.v) {
    await (trailLane = trailLane.then(async () => {
      if (done.v) return
      const comp = i % 2 === 0 ? trailIds.main : trailIds.other
      const am = await restJson(`components/${comp}/workers/${encodeURIComponent(a.agent)}`)
      const tail = am === undefined ? undefined : await oplogPage(comp, a.agent, Math.max(1, Number(am.lastOplogIndex) - 99))
      const mine = (tail ?? []).find((e) => e.input.includes(`dc-${probe}-${i}"`))
      const handle = /"handle":"([^"]+)"/.exec(mine?.input ?? "")?.[1] ?? trails[i]?.handle
      const inboxId = handle === undefined ? undefined : `ShemInbox(${JSON.stringify(handle)})`
      const im = inboxId === undefined ? undefined : await restJson(`components/${trailIds.main}/workers/${encodeURIComponent(inboxId)}`)
      const inbox = im === undefined ? undefined : await oplogPage(trailIds.main, inboxId, 1)
      trails[i] = { read: Date.now() - t, agent: a.agent, revision: am?.componentRevision, status: am?.status, pending: am?.pendingInvocationCount, handle,
        actorTail: tail ?? trails[i]?.actorTail, inboxMeta: im === undefined ? trails[i]?.inboxMeta : { revision: im.componentRevision, createdAt: im.createdAt, status: im.status, last: im.lastOplogIndex },
        inbox: inbox ?? trails[i]?.inbox }
      await new Promise((r) => setTimeout(r, 250))
    }))
    await new Promise((r) => setTimeout(r, 4000))
  }
})())
const request = (i, t = Date.now(), fresh = false) => {
  const a = actorOf(i, fresh ? 900 + i : Math.floor(i / 2) % POOL)
  const done = { v: false }
  const r = timed("router", i, t, fetch(`${base}/${a.path}`, { method: "POST", body: JSON.stringify(a.body), headers: { "idempotency-key": `dc-${probe}-${i}` }, signal: AbortSignal.timeout(60_000) }),
    (status, text) => status === 200 && (i % 2 === 0 ? text === '"rang"' : text.includes('"result"')))
  if (!fresh) follow(i, a, t, done)
  return r.then((x) => { done.v = true; return x })
}
// (twins: TWINS durable agents of each stream's, made before the streams, each request's beside it on the one its index
// names, so that one agent's turn does not queue another's)
const TWINS = 4
const twinPath = (of, i) => `${http}/deploy-twin/${encodeURIComponent(`${probe}-${of}-${i % TWINS}`)}/ping`
const twin = (of, i, t) => timed("twin", i, t, fetch(twinPath(of, i), { method: "POST", body: "{}", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(60_000) }),
  (status, text) => status === 200 && text === '"pong"').then((x) => ({ ...x, of }))
const probeRequest = (i, t = Date.now()) => timed("probe", i, t, fetch(`${http}/deploy-probe/ping`, { method: "POST", body: "{}", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(60_000) }),
  (status, text) => status === 200 && text === '"pong"')
const existing = (i, agent, t = Date.now()) => new Promise((resolve) => execFile("golem", ["agent", "invoke", ...where, agent, "exists"], { encoding: "utf8", timeout: 60_000 },
  (e, out, err) => resolve({ kind: "existing", i, at: t, status: e ? 1 : 200, ok: !e && /true/.test(out), text: `${out}${err}`.slice(-200), ms: Date.now() - t })))

// (its own actors made first, before the streams: the loops of `exists` below run on two actors of their own, as an
// actor runs one invocation at a time, so on a pool actor `exists` would wait behind the router requests a hold
// released to it at once, which is that actor's queue, not a hold of existing agents; and `hangs`, opened. Made while
// the streams ran, with three other servers busy on the machine, 2026-12-14, Golem took 24.3 s to create the router
// of `hangs`'s opening and 34.3 s more to run it, past its 60 s: the check failed before it began)
const own = [actorOf(0, POOL), actorOf(1, POOL)]
phase = "making its two own actors, a first request to each (60 s each)"
for (const a of own) await fetch(`${base}/${a.path}`, { method: "POST", body: JSON.stringify(a.body), signal: AbortSignal.timeout(60_000) }).then((r) => r.text())
const hangsPath = `hangs/${encodeURIComponent(`arg:{"run":${probe}}`)}`
const hangsAgent = `ShemHangs(${JSON.stringify(`arg:{"run":${probe}}`)})`
phase = "opening its actor that never answers (60 s)"
await fetch(`${base}/${hangsPath}/open`, { method: "POST", signal: AbortSignal.timeout(60_000) }).then((r) => r.text())
phase = "making its twins, a first request to each (60 s each)"
for (const of of ["router", "probe"]) for (let k = 0; k < TWINS; k++) await fetch(twinPath(of, k), { method: "POST", body: "{}", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(60_000) }).then((r) => r.text())
phase = "starting its streams"

// (the streams, from before the deploy until TAIL after it)
const results = []
let streaming = true
const streams = [
  (async () => { for (let i = 0; streaming; i++) { const t = Date.now(); results.push(request(i, t), twin("router", i, t)); await new Promise((r) => setTimeout(r, EVERY)) } })(),
  (async () => { for (let i = 0; streaming; i++) { const t = Date.now(); results.push(probeRequest(i, t), twin("probe", i, t)); await new Promise((r) => setTimeout(r, EVERY)) } })()
]
// (the pool made before the deploy: the first 2 * POOL router requests; then the loops of `exists`)
await new Promise((r) => setTimeout(r, (2 * POOL + 2) * EVERY))
for (const agent of own.map((a) => a.agent))
  streams.push((async () => { for (let i = 0; streaming; i++) { const x = existing(i, agent); results.push(x); await x; await new Promise((r) => setTimeout(r, EVERY)) } })())
// (callers that go away: once a second, a router request to `hangs.hang`, which never answers, its caller gone after
// DROPPED; its pool inbox's watch must interrupt it, and the router requests of the same pool slot must not wait for
// that: deploy-disconnect-interrupted, deploy-disconnect-slot-unheld)
phase = "reading Golem's components and current deployment"
const dropped = []
streams.push((async () => {
  while (streaming) {
    const c = new AbortController(), at = Date.now()
    dropped.push({ at, gone: at + DROPPED, answered: fetch(`${base}/${hangsPath}/hang`, { method: "POST", signal: c.signal }).then((r) => r.text()).then((t) => t, () => undefined) })
    setTimeout(() => c.abort(), DROPPED)
    await new Promise((r) => setTimeout(r, 1000))
  }
})())

// (Golem's REST API: the environment, its components, its current deployment)
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const auth = { authorization: `Bearer ${token}` }
const getJson = async (path) => (await fetch(`${api}/v1/${path}`, { headers: auth, signal: AbortSignal.timeout(10_000) })).json()
const componentOf = (name) => {
  const c = execFileSync("golem", ["component", "get", ...where, name, "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  return JSON.parse(c.slice(c.indexOf("{")))
}
const { environmentId: env, componentId: mainId } = componentOf("shemgolem:effect-main")
const otherId = componentOf("shemgolem:effect-other").componentId
const currentDeployment = async () => (await getJson(`envs/${env}`))?.currentDeployment?.deploymentRevision
// (Golem's server log, where each router agent's creation is logged, read from where it is now once the deploy is over:
// SHEM_GOLEM_SERVER_LOG, or else the file the process serving SHEM_GOLEM_API_URL's port writes its output to)
const serverLog = (() => {
  if (process.env.SHEM_GOLEM_SERVER_LOG) return { path: process.env.SHEM_GOLEM_SERVER_LOG }
  try {
    const port = new URL(api).port || "80"
    const pid = execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).trim().split("\n")[0]
    const files = execFileSync("lsof", ["-nP", "-a", "-p", pid, "-d", "1", "-Fn"], { encoding: "utf8" })
    const path = /^n(\/.+)$/m.exec(files)?.[1]
    return path === undefined ? { why: `the server (pid ${pid}) writes its output to no file` } : { path }
  } catch (e) { return { why: `no server log found (${String(e?.message ?? e).split("\n")[0]})` } }
})()
const logFrom = (() => { try { return serverLog.path === undefined ? 0 : statSync(serverLog.path).size } catch { return 0 } })()
const mainRevisionOf = async (d) => (await getJson(`envs/${env}/deployments/${d}/components`))?.values?.find((c) => c.componentName === "shemgolem:effect-main")?.revision
const revisionBefore = await mainRevisionOf(await currentDeployment())

let out = "", err = "", code, currentSeen
phase = "deploying"
writeYaml(patched)
const deployStarted = Date.now()
console.log(`# deploy-check: streams under way (${results.length} requests sent), deploying`)
try {
  const child = process.env.PLAIN
    ? spawn("golem", ["deploy", "-Y", ...where])
    : spawn("node", [process.env.DEPLOY ?? "scripts/deploy.mjs", ...where])
  // (each step the deploy says it has done is said here as it comes, a progress line: a deploy that stalls is seen in
  // the step it stalled in, and one that goes on, each step within scripts/deploy.mjs's own bounds, is not taken for a
  // hang. With four servers each running test.sh on the machine, 2026-12-14, one deploy took over 4 minutes, said
  // nowhere, and was stopped as hung: its new revisions took 75 s to load before the deployment, and Golem 55 s to
  // start the reaper's `revision`, which then ran in 84 ms)
  let line = ""
  child.stdout.on("data", (d) => {
    out += d
    const lines = (line + d).split("\n")
    line = lines.pop()
    for (const l of lines) if (l.startsWith("shem-golem deploy: ")) console.log(`# deploy-check: deploy: ${l.slice(19)}`)
    // (when this check saw the new deployment current, loaded: before it, the earlier deployment's revision is current)
    if (currentSeen === undefined && /is current, its new revisions loaded before it|switched to deployment \d+ in/.test(out)) currentSeen = Date.now()
  })
  child.stderr.on("data", (d) => { err += d })
  code = await new Promise((resolve) => child.on("exit", (c) => resolve(c ?? 1)))
}
finally { writeYaml(yaml) }
const deployEnded = Date.now()
// (each phase says when it is over, so that a run that stalls is seen in the phase it stalled in: progress.mjs stops a
// check silent for its deadline, and this one was silent from its start to its first check, a deploy and a read of
// Golem's log, both of which take longer on a busy machine)
console.log(`# deploy-check: the deploy exited ${code} after ${deployEnded - deployStarted} ms`)
phase = "after the deploy, ending its streams and checking what they saw"
await new Promise((r) => setTimeout(r, TAIL))
streaming = false
await Promise.all(streams)
const all = await Promise.all(results)
console.log(`# deploy-check: the streams ended, ${all.length} requests answered or given up ${Date.now() - deployEnded} ms after the deploy`)
const revisionAfter = await mainRevisionOf(await currentDeployment())
// (each router agent's creation in Golem's log: its `create_worker` call's end, logged with its duration, and the agent
// it made, named in its spans; `{ end, ms, uri }` by agent, each agent's creations in order; likewise Golem's interrupts
// of agents and its starts of a request's invocation on an agent, `invoke_agent_session`. At DEBUG, as npm test's server
// runs (scripts/golem-server.mjs), also each HTTP request's receipt by Golem, `begins` (its path's receipts, in order),
// and each router agent's pickup of an invocation from its queue, `pickups` (by agent, `{ t, key }` per invocation,
// its first record): Golem's own record of when it received a request and when the router agent began to run it)
const creations = new Map(), interrupts = new Map(), sessions = new Map(), begins = new Map(), pickups = new Map()
// (and, at DEBUG, the times Golem logged each agent as not running its code: scripts/golem-log.mjs's `pauseReader`)
let loggedByAgent = new Map()
// (read again once the dropped callers' invocations are over, for Golem's interrupts of their routers, which come after)
let logRead
const readServerLog = () => {
  creations.clear(); interrupts.clear(); sessions.clear(); begins.clear(); pickups.clear()
  const pauses = pauseReader()
  loggedByAgent = pauses.intervals
  try {
    if (serverLog.path === undefined) throw new Error(serverLog.why)
    let records = 0, debug = 0
    const seen = new Set()
    forEachRecord(serverLog.path, logFrom, (rec) => {
      records++
      pauses.see(rec)
      if (rec.level === "DEBUG") debug++
      const m = /^Call to executor succeeded, duration_ms: (\d+),.*op: "(create_worker|interrupt_worker|invoke_agent_session)"/.exec(rec.msg)
      if (m) {
        const agent = agentOf(rec)
        if (agent === undefined) return
        const into = m[2] === "create_worker" ? creations : m[2] === "interrupt_worker" ? interrupts : sessions
        into.set(agent, [...(into.get(agent) ?? []), { end: rec.t, ms: Number(m[1]), uri: uriOf(rec) }])
        return
      }
      const b = /^Begin http request handling, method: \w+, path: "([^"]*)"/.exec(rec.msg)
      if (b) { begins.set(b[1], [...(begins.get(b[1]) ?? []), rec.t]); return }
      const pick = rec.spans.find((s) => s.includes("invocation_queue_pickup with ") && s.includes("/ShemHttp()["))
      if (pick !== undefined) {
        const key = /idempotency_key: (\S+?)(?:,|$)/.exec(pick)?.[1], agent = agentOf({ spans: [pick], msg: "" })
        if (key === undefined || agent === undefined || seen.has(key)) return
        seen.add(key)
        pickups.set(agent, [...(pickups.get(agent) ?? []), { t: rec.t, key }])
      }
    })
    logRead = { path: serverLog.path, bytes: statSync(serverLog.path).size - logFrom, records, debug, creations: creations.size, interrupts: interrupts.size, begins: begins.size }
  } catch (e) { logRead = { why: String(e?.message ?? e).split("\n")[0] } }
}
{
  const t = Date.now()
  readServerLog()
  console.log(`# deploy-check: Golem's log read, ${logRead.bytes === undefined ? `not: ${logRead.why}` : `${Math.round(logRead.bytes / 1e6)} MB, ${logRead.records} records`} in ${Date.now() - t} ms`)
}
// (a router's creation as Golem logged it: when Golem began it, `start`, and ended it; Golem's receipt of its request,
// `begin`, the last receipt of the creation's path before the creation began; and the router agent's pickup of the
// request's invocation, `pickup`, its first after the creation (not the agent's `initialize`, `init-` keyed))
for (const x of all)
  if (x.kind === "router" && x.agent !== undefined) {
    const c = creations.get(x.agent)
    if (c !== undefined && c.length === 1) x.creation = { start: c[0].end - c[0].ms, end: c[0].end, ms: c[0].ms, uri: c[0].uri }
    else if (c !== undefined) x.creation = { many: c.length }
    if (x.creation?.uri !== undefined) {
      // (the creation's start is its end less its logged duration, whole milliseconds: up to 1 ms early)
      const b = (begins.get(x.creation.uri) ?? []).filter((t) => t <= x.creation.start + 1)
      if (b.length > 0) x.begin = b[b.length - 1]
      x.pickup = (pickups.get(x.agent) ?? []).find((p) => !p.key.startsWith("init-") && p.t >= x.creation.start)?.t
    }
  }
mkdirSync("golem-temp", { recursive: true })
writeFileSync(`golem-temp/deploy-check-${probe}.json`, JSON.stringify({ deployStarted, deployEnded, currentSeen, revisionBefore, revisionAfter, logRead, out, results: all }))

const said = out.split("\n").filter((l) => l.startsWith("shem-golem deploy:")).map((l) => l.slice(19)).join("; ")
if (code !== 0) { console.log(`not ok - deploy-loads: the deploy failed: ${said} ${err.slice(-500)}`.replace(/\n/g, " ")); process.exit(1) }

let failed = false
// (the checks whose bounds are times measured on a server running nothing else (SHEM, EXISTING, FREE, TAIL, PROMPT):
// with three other servers deploying on the same machine, 2026-12-14, routers were received over FREE with no creation
// logged for them and Shem's part went over SHEM with 5,302 ms not proven Golem's; each such failure says so)
const timeBound = new Set(["deploy-router-within-golem-hold", "deploy-router-shem-strict", "deploy-disconnect-prompt", "deploy-disconnect-slot-unheld", "deploy-existing-unheld"])
const report = (name, wrong, line) => {
  if (wrong.length === 0) console.log(`ok - ${name}: ${line}`)
  else { failed = true; console.log(`not ok - ${name}: ${line}; ${wrong.length} wrong: ${wrong.slice(0, 6).join(", ")}${timeBound.has(name) ? " (bounds for a server running nothing else)" : ""}`) }
}
const of = (kind) => all.filter((x) => x.kind === kind)
const probes = of("probe")
const at = (x) => `+${x.at - deployStarted} ms`
const longest = (xs) => xs.length === 0 ? "none" : `${Math.max(...xs.map((x) => x.ms))} ms`
const during = (xs) => xs.filter((x) => x.at >= deployStarted && x.at <= deployEnded)
const after = (xs) => xs.filter((x) => x.at > deployEnded)
// (the machine's lag over a wait: the most the `existing` invocations overlapping it, from an EVERY before it, took
// over their median in this run, LAG_FACTOR above)
const existingOk = of("existing").filter((x) => x.ok)
const median = existingOk.length === 0 ? 0 : existingOk.map((x) => x.ms).sort((a, b) => a - b)[Math.floor(existingOk.length / 2)]
const lagIn = (from, to) => Math.max(0, ...existingOk.filter((x) => x.at <= to && x.at + x.ms >= from - EVERY).map((x) => x.ms - median))
const deployLine = `the ${deployEnded - deployStarted} ms deploy`

// (why a router request's wait, from its send to its router agent's receipt of it, is not proven Golem's: `undefined`
// once it is. Proven from Golem's own records of the request, its DEBUG server log: Golem received the request (`begin`)
// at or after its send, began its router agent's creation for it after that (the creation's span names the request's
// path), and the router agent picked the request's invocation up (`pickup`) at or before it received it; from `begin` to
// `pickup` the request was in Golem's hands, the router having run nothing of it. What is left of the wait (from the send
// to Golem's receipt, the client's and the machine's; from the pickup to the router's receipt, the router's own start) is
// held to FREE, as a wait not held by Golem is. And the router was on the revision current when Golem began it, the
// earlier one before this check saw the new deployment current, the new one after. Before, the creation alone was held
// to fixed margins around the send and the receipt (60 ms and 1.25 s), and a creation Golem began 73 ms
// after the send failed it (deploy-check-1797205646371): the margin measured what Golem's log now shows)
const golemsWait = (x) => {
  if (logRead.path === undefined) return `Golem's server log could not be read (${logRead.why})`
  if (logRead.debug === 0) return "Golem's server log has no DEBUG records (npm test runs its server at -vvv: scripts/golem-server.mjs)"
  if (x.agent === undefined) return "its router agent's id is not in its trace"
  if (x.creation === undefined) return `no creation of its router agent ${x.agent} in Golem's server log`
  if (x.creation.many !== undefined) return `${x.creation.many} creations of its router agent ${x.agent} in Golem's server log`
  if (x.begin === undefined) return `no receipt by Golem of its request (${x.creation.uri}) before its router agent's creation began`
  if (x.pickup === undefined) return `no pickup of its request's invocation by its router agent in Golem's server log`
  if (x.begin < x.at - 1) return `Golem's receipt of ${x.creation.uri} matched is ${Math.round(x.at - x.begin)} ms before its send`
  if (x.pickup > x.t0 + 1) return `its router agent picked its invocation up ${Math.round(x.pickup - x.t0)} ms after its router received it`
  const golem = x.pickup - x.begin, left = x.t0 - x.at - golem
  if (left > FREE) return `Golem held it ${Math.round(golem)} ms (from its receipt, ${Math.round(x.begin - x.at)} ms after the send, to its router agent's pickup, ${Math.round(x.t0 - x.pickup)} ms before its receipt), and ${Math.round(left)} ms is left, over ${FREE} ms`
  const rev = /router rev (\d+)/.exec(x.trace.find(([s]) => s.startsWith("actor-metadata rev "))?.[0] ?? "")?.[1]
  const current = currentSeen !== undefined && x.creation.start > currentSeen ? revisionAfter : revisionBefore
  if (rev === undefined) return "its router's revision is not in its trace"
  if (String(current) !== rev) return `its router was on revision ${rev}, not ${current}, current when Golem began it`
  x.golemHeld = Math.round(golem)
  return undefined
}
// deploy-router-within-golem-hold, deploy-router-shem-strict, deploy-router-pooled (each router request's trace: when
// its router agent received it, `t0`, and its steps from there; see `timed`)
{
  const wrong = all.filter((x) => !x.ok).map((x) => `${x.kind} #${x.i} at ${at(x)}: ${x.status} ${x.text.slice(0, x.status === 500 ? 1500 : 80)}`)
  // (every router request, those sent before the deploy began included: one sent just before it can be received during
  // it, and is held to the same bound; before, only those sent during it were checked)
  const routers = of("router")
  const shem = [], unpooled = [], over = []
  let proven = 0, worstFree = 0, worstShem = 0, pooled = 0, existing = 0
  for (const x of routers) {
    if (x.trace === undefined) { wrong.push(`router #${x.i} at ${at(x)}: no trace (is SHEM_GOLEM_TRACE "1" in golem.yaml?)`); continue }
    const step = (prefix) => x.trace.find(([s]) => s.startsWith(prefix))
    const waited = x.t0 - x.at
    if (waited <= FREE) worstFree = Math.max(worstFree, waited)
    else {
      const why = golemsWait(x)
      if (why === undefined) proven++
      else wrong.push(`router #${x.i} at ${at(x)}: received after ${waited} ms, over ${FREE} ms, and not proven Golem's: ${why}`)
    }
    // (an existing actor's request: its actor's agent there when the router looked; Shem's part, from the router's
    // receipt of it to the end of its answer's body as this check read it, without its actor's move, if any: a
    // streamed answer's router returns its response at its first element, and its body goes on)
    const meta = step("actor-metadata rev ")
    if (meta === undefined || meta[0].startsWith("actor-metadata rev undefined")) continue
    existing++
    const asked = step("move: asked"), ended = step("move: ended")
    const own = (x.at + x.ms - x.t0) - (asked !== undefined && ended !== undefined ? ended[1] - asked[1] : 0)
    worstShem = Math.max(worstShem, own)
    x.shemPart = own
    if (own > SHEM) over.push(x)
    if (x.trace.some(([s]) => / in pool-\d+-\d+\)$/.test(s))) pooled++
    else unpooled.push(`router #${x.i} at ${at(x)}: its call had an inbox of its own (${x.trace.filter(([s]) => s.startsWith("invoke: sent") || s.startsWith("pool:")).map(([s]) => s).join("; ")})`)
  }
  report("deploy-router-within-golem-hold", wrong, `${routers.length} router requests (${routers.filter((x) => x.at < deployStarted).length} sent before ${deployLine}, the rest during it and after) and ${during(probes).length} probes during it; the longest router request ${longest(routers)}, probe ${longest(during(probes))}; ${proven} received later, each proven Golem's from its server log, the others within ${worstFree} ms (bound ${FREE} ms)`)
  // (a request over SHEM passes only on Golem's own record of the rest: its pauses on the request's path, read from the
  // oplogs of its actor's agent and its pool inbox and from Golem's server log, scripts/golem-pauses.mjs; what is left
  // is Shem's, held to SHEM)
  let worstLeft = 0
  for (const x of over) {
    const a = actorOf(x.i, Math.floor(x.i / 2) % POOL)
    const slot = x.trace.map(([s]) => / in (pool-\d+-\d+)\)$/.exec(s)?.[1]).find((s) => s !== undefined)
    const names = [a.agent, ...(slot === undefined ? [] : [`ShemInbox(${JSON.stringify(slot)})`])]
    const path = [await cachedOplog(x.i % 2 === 0 ? mainId : otherId, a.agent), ...(slot === undefined ? [] : [await cachedOplog(mainId, names[1])])]
    const g = golemShare(path, x.t0, x.at + x.ms, names.map((n, k) => loggedPauses(loggedByAgent.get(n) ?? [], path[k])))
    const left = x.shemPart - g.ms
    worstLeft = Math.max(worstLeft, left)
    x.golemShare = g
    if (left > SHEM) shem.push(`router #${x.i} at ${at(x)}: Shem's part ${x.shemPart} ms, over ${SHEM} ms, ${g.ms} ms of it proven Golem's (${g.intervals.length} pauses in the oplogs of ${a.agent}${slot === undefined ? "" : ` and ${slot}`}), ${left} ms left`)
  }
  report("deploy-router-shem-strict", shem, `${existing} requests to existing actors, Shem's part at most ${worstShem} ms (bound ${SHEM} ms, moves apart)${over.length === 0 ? "" : `; ${over.length} over it, each but ${SHEM} ms proven Golem's pauses from the oplogs on its path (scripts/golem-pauses.mjs), at most ${worstLeft} ms left`}`)
  report("deploy-router-pooled", unpooled, `${pooled} of ${existing} requests to existing actors answered through the pool inboxes`)
}
// deploy-disconnect-interrupted, deploy-disconnect-slot-unheld (the `hangs.hang` requests whose callers went away: each
// invocation interrupted, none left open, within 15 s of the last; and each router request to an existing actor whose
// call shared a pool inbox with one of them, received after that caller went away during the deploy, within SHEM of
// Shem's part, as every such request is: the watch on an inbox's callers runs in a reaper, not in the inbox, so it
// holds up no call of the inbox. Each dropped call's slot is read from its wire in the hangs actor's oplog)
{
  const answered = (await Promise.all(dropped.map((d) => d.answered))).filter((t) => t !== undefined)
  let open = -1
  const until = Math.max(...dropped.map((d) => d.gone)) + 15_000
  // (asked at least once: the checks before this one read oplogs, and once took past `until`, so that the count was
  // never asked for and read -1, deploy-check-1797198473995; how soon each was interrupted is deploy-disconnect-prompt's)
  do {
    open = await fetch(`${base}/${hangsPath}/open`, { method: "POST", signal: AbortSignal.timeout(10_000) }).then((r) => r.text()).then(Number, () => -1)
    if (open === 0) break
    await new Promise((r) => setTimeout(r, 1000))
  } while (Date.now() < until)
  const entries = []
  for (let from = 1; ;) {
    const j = await restJson(`components/${mainId}/workers/${encodeURIComponent(hangsAgent)}/oplog?count=200&from=${from}`)
    if (j === undefined || j.entries.length === 0) break
    entries.push(...j.entries.map((e) => ({ t: entryOf(e).timestamp, input: stringsIn(entryOf(e).invocation ?? "").join(" ") })))
    if (!j.next) break
    from = j.next.nextOplogIndex
  }
  const calls = new Map()
  for (const e of entries) {
    const handle = /\\?"handle\\?":\\?"([^"\\]+)/.exec(e.input)?.[1], slot = /\\?"inbox\\?":\\?"(pool-\d+-\d+)/.exec(e.input)?.[1]
    // (its router agent, from the wire's invocation context, which names the agent that sent it)
    const router = /ShemHttp\(\)\[[0-9a-f-]+\]/.exec(e.input)?.[0]
    if (handle !== undefined && slot !== undefined && /\\?"method\\?":\\?"hang/.test(e.input) && !calls.has(handle)) calls.set(handle, { slot, t: Date.parse(e.t), router })
  }
  // (each dropped call's interruption, the end wire Shem's watch sends the actor: on a failure, which calls have none)
  // (and which of its slot's two watchers sent it, from its invocation context: src/shem-golem.ts's TAKEOVER)
  const ends = new Map(), enders = new Map()
  for (const h of calls.keys()) {
    const e = entries.find((x) => x.input.includes(h) && /\\?"t\\?":\\?"end\\?"/.test(x.input))
    if (e !== undefined) { ends.set(h, Date.parse(e.t)); enders.set(h, /ShemWatcher\(\\?"(pool-\d+-\d+\+?)\\?"\)/.exec(e.input)?.[1]) }
  }
  const unended = [...calls].filter(([h]) => !ends.has(h)).map(([h, c]) => `${h} in ${c.slot}, sent at ${at({ at: c.t })}: no end wire`)
  // deploy-disconnect-prompt: Golem tells a router agent nothing of a caller that went away while it waits for a
  // non-streamed answer until its HTTP session's cleanup timeout (2 s by default), when it interrupts the router agent
  // and logs that (`interrupt_worker`, README, Disconnects); from then the invocation is Shem's to interrupt: each end
  // wire within PROMPT of Golem's logged interrupt of its router
  {
    readServerLog()
    const late = [], shemShares = [], provenPrompt = [], bounds = []
    for (const [h, c] of calls) {
      if (!ends.has(h)) continue
      const logged = c.router === undefined ? undefined : interrupts.get(c.router)
      if (logRead.path === undefined) { late.push(`${h}: Golem's server log could not be read (${logRead.why})`); continue }
      if (c.router === undefined) { late.push(`${h}: its router agent is not in its wire`); continue }
      if (logged === undefined || logged.length !== 1) { late.push(`${h}: ${logged?.length ?? "no"} interrupts of its router ${c.router} in Golem's server log`); continue }
      const shem = ends.get(h) - logged[0].end
      // (one over PROMPT passes only on Golem's own record of the rest: from the oplogs of its slot's watcher and pool
      // inbox, the time the watcher had an invocation queued and ran none, the time the inbox did so while the watcher
      // waited on it, and the time the watcher waited inside Golem's host call that reads a router's status,
      // scripts/golem-pauses.mjs; what is left is held to PROMPT)
      let left = shem
      const bound = PROMPT + LAG_FACTOR * lagIn(logged[0].end, ends.get(h))
      bounds.push(bound)
      if (shem > bound) {
        const [wName, iName] = [`ShemWatcher(${JSON.stringify(enders.get(h) ?? c.slot)})`, `ShemInbox(${JSON.stringify(c.slot)})`]
        const [watcher, inbox] = [await cachedOplog(mainId, wName), await cachedOplog(mainId, iName)]
        // (the inbox's pauses only while the watcher waits on it, inside its call to the inbox; with the times Golem's
        // DEBUG log shows either not running its code while it had work, scripts/golem-pauses.mjs's `loggedPauses`)
        const onInbox = hostCalls(watcher, /invoke_and_await/)
        const inboxPauses = queuedGaps(inbox).flatMap((p) => onInbox.map((w) => ({ from: Math.max(p.from, w.from), to: Math.min(p.to, w.to) })).filter((x) => x.to > x.from))
        const inboxLogged = loggedPauses(loggedByAgent.get(iName) ?? [], inbox).flatMap((p) => onInbox.map((w) => ({ from: Math.max(p.from, w.from), to: Math.min(p.to, w.to) })).filter((x) => x.to > x.from))
        const golems = [...queuedGaps(watcher), ...inboxPauses, ...hostCalls(watcher, /get_agent_metadata/), ...loggedPauses(loggedByAgent.get(wName) ?? [], watcher), ...inboxLogged]
        const g = Math.round(covered(golems, logged[0].end, ends.get(h)))
        left = shem - g
        provenPrompt.push(g)
        if (left > bound) late.push(`${h} in ${c.slot}: its end wire ${Math.round(shem)} ms after Golem interrupted its router, ${g} ms of it proven Golem's, ${Math.round(left)} ms left (bound ${Math.round(bound)} ms)`)
      }
      shemShares.push(left)
    }
    if (calls.size > 0 && shemShares.length === 0) late.push("no end wire matched to Golem's interrupt of its router (the case was not made)")
    const span = (xs) => xs.length === 0 ? "none" : `${Math.round(Math.min(...xs))} ms to ${Math.round(Math.max(...xs))} ms`
    report("deploy-disconnect-prompt", late, `${shemShares.length} end wires ${span(shemShares)} after Golem's logged interrupt of their router, Golem's proven part apart (bound ${PROMPT} ms and ${LAG_FACTOR} times the lag measured beside each: ${span(bounds)})${provenPrompt.length === 0 ? "" : `; ${provenPrompt.length} over it, ${span(provenPrompt)} of each proven Golem's from the oplogs of its slot's watcher and inbox`}`)
  }
  report("deploy-disconnect-interrupted", open === 0 ? [] : [`${open} still open 15 s after the last caller went away`, ...unended], `${dropped.length} callers gone ${DROPPED} ms after their request (${dropped.filter((d) => d.gone >= deployStarted && d.gone <= deployEnded).length} during the deploy), every invocation interrupted (its end wire at most ${ends.size === 0 ? "none" : `${Math.max(...[...calls].filter(([h]) => ends.has(h)).map(([h, c]) => ends.get(h) - c.t - DROPPED))} ms`} after its caller went)`)
  // (a dropped call's slot, from its wire's time: its caller went away DROPPED after the send, so within about DROPPED
  // of the wire)
  const goneIn = new Map()
  for (const { slot, t } of calls.values()) {
    const gone = t + DROPPED
    if (gone >= deployStarted && gone <= deployEnded) goneIn.set(slot, Math.min(goneIn.get(slot) ?? Infinity, gone))
  }
  const sharing = of("router").filter((x) => x.shemPart !== undefined && x.trace.some(([s]) => {
    const slot = / in (pool-\d+-\d+)\)$/.exec(s)?.[1]
    return slot !== undefined && goneIn.has(slot) && x.t0 > goneIn.get(slot)
  }))
  // (less what deploy-router-shem-strict proved Golem's pauses)
  const slow = sharing.filter((x) => x.shemPart - (x.golemShare?.ms ?? 0) > SHEM).map((x) => `router #${x.i} at ${at(x)}: Shem's part ${x.shemPart} ms, over ${SHEM} ms, ${x.golemShare?.ms ?? 0} ms of it proven Golem's`)
  if (answered.length > 0) slow.push(`${answered.length} hang requests answered: ${answered.join(", ").slice(0, 120)}`)
  if (calls.size === 0) slow.push("no hang call found in the hangs actor's oplog (the case was not made)")
  else if (goneIn.size === 0) slow.push("no caller went away during the deploy (the case was not made)")
  else if (sharing.length === 0) slow.push("no router request shared a pool inbox with a gone caller after it went (the case was not made)")
  report("deploy-disconnect-slot-unheld", slow, `${calls.size} dropped calls in ${new Set([...calls.values()].map((c) => c.slot)).size} pool slots (${goneIn.size} slots with a caller gone during the deploy); ${sharing.length} router requests through those slots after, Shem's part at most ${sharing.length === 0 ? "none" : `${Math.max(...sharing.map((x) => x.shemPart))} ms`} (bound ${SHEM} ms)`)
}
// deploy-nothing-held-after
{
  // (each request sent after the deploy returned, held to what an unheld request took in this run, its own lag and the
  // reference's apart, the lag measured beside each by its twin, sent at the same moment through the same gateway to an
  // agent that exists (no creation, so no hold of Golem's for a load): a request's lag is its twin's time less the
  // twins' median before the deploy. The reference is the most a router request during the deploy that Golem did not
  // hold took, less LAG_FACTOR times its lag; a request's bound, the reference plus LAG_FACTOR times its own lag. Not
  // held: received by its router within the longest receipt of a router request answered before the deploy began (its
  // quiet send) plus LAG_FACTOR times its own lag. A probe is a router request's creation without Shem's call, so it is
  // held to the same. Before: SHEM, 5 s, failed a router request of 5,274 ms under test-all's load, 2026-12-16, that
  // took 590 ms alone; the lag of the `existing` invocations overlapping a request, a CLI's start each, every 200 ms on
  // two agents, missed what a request through the gateway suffered at load 139: 18 requests up to 7,975 ms over bounds
  // of 4,033 ms to 4,929 ms, 2026-12-16. A request held for a load after the deploy (with `golem deploy` alone,
  // PLAIN=1, 5.2 s to 37.3 s) fails, its twin, not held, answering at its median)
  const twins = new Map(of("twin").map((x) => [`${x.of} ${x.i}`, x]))
  const before = of("twin").filter((x) => x.ok && x.at + x.ms < deployStarted).map((x) => x.ms).sort((a, b) => a - b)
  const median = before.length === 0 ? undefined : before[Math.floor(before.length / 2)]
  /** A request's lag, from its twin: undefined if its twin did not answer, or none did before the deploy. */
  const lagOf = (x) => { const t = twins.get(`${x.kind} ${x.i}`); return t === undefined || !t.ok || median === undefined ? undefined : Math.max(0, t.ms - median) }
  const phaseOf = (x) => x.at < deployStarted ? `${deployStarted - x.at} ms before the deploy` : x.at <= deployEnded ? `${x.at - deployStarted} ms into the deploy` : `${x.at - deployEnded} ms after the deploy returned`
  const quietSend = Math.max(-Infinity, ...of("router").filter((x) => x.ok && x.t0 !== undefined && x.at + x.ms < deployStarted).map((x) => x.t0 - x.at))
  const unheld = of("router").filter((x) => x.ok && x.t0 !== undefined && lagOf(x) !== undefined && x.at >= deployStarted && x.at <= deployEnded && x.t0 - x.at <= quietSend + LAG_FACTOR * lagOf(x))
  const setter = unheld.reduce((m, x) => m === undefined || x.ms - LAG_FACTOR * lagOf(x) > m.ms - LAG_FACTOR * lagOf(m) ? x : m, undefined)
  const reference = setter === undefined ? -Infinity : setter.ms - LAG_FACTOR * lagOf(setter)
  const xs = [...after(of("router")), ...after(probes)]
  const bound = (x) => lagOf(x) === undefined ? undefined : reference + LAG_FACTOR * lagOf(x)
  const wrong = []
  for (const x of xs) {
    const b = bound(x), t = twins.get(`${x.kind} ${x.i}`)
    if (b === undefined) wrong.push(`${x.kind} #${x.i} at ${at(x)} (${phaseOf(x)}): ${x.ms} ms, its twin ${t === undefined ? "not sent" : `not answered (${t.text.slice(0, 80)})`}, so no bound`)
    else if (x.ms > b) wrong.push(`${x.kind} #${x.i} at ${at(x)} (${phaseOf(x)}): ${x.ms} ms, over ${Math.round(b)} ms (its twin ${t.ms} ms, its lag ${lagOf(x)} ms over the twins' median ${median} ms; the reference ${Math.round(reference)} ms)`)
  }
  if (median === undefined) wrong.push("no twin answered before the deploy began (the case was not made)")
  else if (quietSend === -Infinity) wrong.push("no router request answered before the deploy began (the case was not made)")
  else if (setter === undefined) wrong.push("no router request during the deploy was received unheld (the case was not made)")
  const bounds = xs.map(bound).filter((b) => b !== undefined && Number.isFinite(b))
  const lags = xs.map(lagOf).filter((l) => l !== undefined)
  report("deploy-nothing-held-after", wrong,
    `${xs.length} requests in the ${TAIL} ms after it returned, the longest ${longest(xs)} (bounds ${bounds.length === 0 ? "none" : `${Math.round(Math.min(...bounds))} ms to ${Math.round(Math.max(...bounds))} ms`}, their lags ${lags.length === 0 ? "none" : `${Math.min(...lags)} ms to ${Math.max(...lags)} ms`}); the reference ${setter === undefined ? "none" : `${Math.round(reference)} ms, from router #${setter.i} (${phaseOf(setter)}): ${setter.ms} ms, its lag ${lagOf(setter)} ms`}, the most of ${unheld.length} router requests during the deploy that Golem did not hold (received within the ${quietSend} ms quiet send and ${LAG_FACTOR} times their lag), less ${LAG_FACTOR} times their lag; the twins' median before the deploy ${median ?? "none"} ms, of ${before.length}`)
}
// deploy-existing-unheld
{
  const xs = of("existing")
  report("deploy-existing-unheld", xs.filter((x) => x.ms > EXISTING).map((x) => `#${x.i} at ${at(x)}: ${x.ms} ms`),
    `${xs.length} invocations (${during(xs).length} during it), the longest ${longest(xs)} (bound ${EXISTING} ms)`)
}
// deploy-loaded-before-current (this script's deploy only: not with DEPLOY or PLAIN)
if (process.env.DEPLOY === undefined && process.env.PLAIN === undefined) {
  const loaded = [...out.matchAll(/shem-golem deploy: (\S+): revision \d+ loaded in \d+ ms, before its deployment/g)].map((m) => m[1])
  const current = /deployment \d+ is current, its new revisions loaded before it/.test(out)
  report("deploy-loaded-before-current", current && loaded.length === 2 && !/switched back/.test(out) ? [] : [said],
    `${loaded.join(" and ")} loaded before the deployment became current, nothing switched back`)
}

const t = Date.now()
const [main, other] = await Promise.all([request(0, t, true), request(1, t, true)])
const line = `the deploy (${said}), then main ${main.status} in ${main.ms} ms, other ${other.status} in ${other.ms} ms`
if (main.ok && other.ok) console.log(`ok - deploy-loads: ${line}`)
else { failed = true; console.log(`not ok - deploy-loads: ${line}: ${main.text.slice(0, 200)} ${other.text.slice(0, 200)}`.replace(/\n/g, " ")) }

// deploy-pool-current: after the deploy, each of the router component's 16 pool inboxes (`ShemInbox("pool-2-<n>")`,
// INBOX_POOL and POOL in src/shem-golem.ts) runs the deployed revision (the reaper's `pool` updates them: a pool inbox is
// never deleted, so nothing else moves it). deploy-pool-history-bounded: each one's oplog ends in a snapshot taken after
// its last invocation, so it recovers, and is updated, from its state and at most one invocation's history, whatever it
// has done (its snapshot policy: one after every invocation). Read through the REST API, its oplog's last page.
// deploy-pool-calls-nothing: no invocation of a pool inbox from the deploy's start on called another agent or scheduled
// anything (a host call of Golem's RPC: `golem::rpc::...`), so none waits on Golem for another agent with the calls of
// its slot behind it; before, `checkCall` interrupted invocations and scheduled deletions, and `pollCall` and `arrived`
// scheduled checks, from inside the inbox. Read from each inbox's oplog, its entries since the deploy began.
{
  const deployedRev = await mainRevisionOf(await currentDeployment())
  const behind = [], unbounded = [], calling = []
  let since = 0, invocations = 0
  for (let n = 0; n < 16; n++) {
    const name = `ShemInbox("pool-2-${n}")`
    const path = `components/${mainId}/workers/${encodeURIComponent(name)}`
    const m = await getJson(path).catch(() => undefined)
    const page = async (from) => (await getJson(`${path}/oplog?from=${from}&count=100`).catch(() => undefined))?.entries ?? []
    if (m !== undefined) {
      const seen = []
      for (let from = Math.max(1, Number(m.lastOplogIndex ?? 0) - 99); from >= 1; from = Math.max(1, from - 100)) {
        const es = await page(from)
        seen.unshift(...es.filter((e) => !seen.some((x) => x.oplogIndex === e.oplogIndex)))
        if (from === 1 || es.length === 0 || Date.parse(entryOf(es[0]).timestamp) < deployStarted) break
      }
      const mine = seen.filter((e) => Date.parse(entryOf(e).timestamp) >= deployStarted)
      invocations += mine.filter((e) => entryOf(e).type === "AgentInvocationFinished").length
      const rpc = mine.filter((e) => /^golem::rpc::/.test(entryOf(e).functionName ?? ""))
      if (rpc.length > 0) calling.push(`${name}: ${rpc.length} calls (${[...new Set(rpc.map((e) => entryOf(e).functionName))].join(", ")}) in its invocations`)
      // (a host call whose entry Golem left out cannot be told apart from a call to another agent)
      const unseen = mine.filter((e) => entryOf(e).omitted !== undefined && entryOf(e).type === "Start")
      if (unseen.length > 0) calling.push(`${name}: ${unseen.length} host calls whose entries Golem left out (${unseen.map((e) => `entry ${e.oplogIndex}, ${entryOf(e).omitted} bytes`).join(", ")})`)
    }
    if (m?.componentRevision !== deployedRev) behind.push(`${name} on ${m?.componentRevision ?? "nothing (not there)"}`)
    if (m === undefined) { unbounded.push(`${name}: not there`); continue }
    const last = Number(m.lastOplogIndex ?? 0)
    const entries = await page(Math.max(1, last - 99))
    // (its last invocation's end, and a snapshot after it: Golem writes the snapshot just after the end, so one read
    // between the two is read again, from that end, a second later)
    const ended = entries.filter((e) => entryOf(e).type === "AgentInvocationFinished").at(-1)?.oplogIndex
    if (ended === undefined) { unbounded.push(`${name}: no invocation ended in its last ${entries.length} entries (to ${last})`); continue }
    let rest = entries.filter((e) => e.oplogIndex > ended)
    if (!rest.some((e) => entryOf(e).type === "Snapshot")) { await new Promise((r) => setTimeout(r, 1000)); rest = (await page(ended + 1)) }
    const snap = rest.find((e) => entryOf(e).type === "Snapshot")
    if (snap === undefined) unbounded.push(`${name}: no snapshot after its last invocation's end (entry ${ended})`)
    else since = Math.max(since, snap.oplogIndex - ended)
  }
  report("deploy-pool-current", behind, `the 16 pool inboxes on the deployed revision ${deployedRev}`)
  report("deploy-pool-history-bounded", unbounded, `each pool inbox has a snapshot after its last invocation (at most ${since} entries after its end)`)
  if (invocations === 0) calling.push("no pool inbox invocation since the deploy began (the case was not made)")
  report("deploy-pool-calls-nothing", calling, `${invocations} pool inbox invocations since the deploy began, none calling another agent`)
  // deploy-senders-current: each of the component's 16 senders (`ShemSender("pool-2-<n>")`), through which every wire
  // to an actor goes, on the deployed revision (moved with the pool inboxes, `movePool`, or by the reaper's `pool`),
  // with a snapshot after its last invocation, as a pool inbox: none is left on a revision a send would load
  const sendersBehind = []
  for (let n = 0; n < 16; n++) {
    const name = `ShemSender("pool-2-${n}")`
    const path = `components/${mainId}/workers/${encodeURIComponent(name)}`
    const m = await getJson(path).catch(() => undefined)
    if (m?.componentRevision !== deployedRev) { sendersBehind.push(`${name} on ${m?.componentRevision ?? "nothing (not there)"}`); continue }
    const entries = (await getJson(`${path}/oplog?from=${Math.max(1, Number(m.lastOplogIndex ?? 0) - 99)}&count=100`).catch(() => undefined))?.entries ?? []
    const ended = entries.filter((e) => entryOf(e).type === "AgentInvocationFinished").at(-1)?.oplogIndex
    if (ended !== undefined && !entries.some((e) => e.oplogIndex > ended && entryOf(e).type === "Snapshot")) {
      await new Promise((r) => setTimeout(r, 1000))
      const again = (await getJson(`${path}/oplog?from=${ended + 1}&count=100`).catch(() => undefined))?.entries ?? []
      if (!again.some((e) => entryOf(e).type === "Snapshot")) sendersBehind.push(`${name}: no snapshot after its last invocation's end (entry ${ended})`)
    }
  }
  report("deploy-senders-current", sendersBehind, `the 16 senders on the deployed revision ${deployedRev}, each with a snapshot after its last invocation`)
}

// ---- a deploy that fails, or is stopped, after switching back: it switches forward first
// (the actors' oplogs, kept beside the requests: when and in which invocation each answered, for a slow one's account)
const actorsOplog = {}
const strings = (x, out = []) => { if (typeof x === "string") out.push(x); else if (x && typeof x === "object") for (const v of Object.values(x)) strings(v, out); return out }
for (let k = 0; k <= POOL; k++)
  for (const [i, comp] of [[0, mainId], [1, otherId]]) {
    const agent = actorOf(i, k).agent
    const entries = []
    for (let from = 1; ;) {
      const r = await fetch(`${api}/v1/components/${comp}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${from}`, { headers: auth, signal: AbortSignal.timeout(10_000) }).catch(() => undefined)
      if (r === undefined || r.status !== 200) break
      const j = await r.json()
      entries.push(...j.entries.map((e) => ({ i: e.oplogIndex, t: entryOf(e).timestamp, type: entryOf(e).type, method: entryOf(e).methodName ?? entryOf(e).functionName, input: strings(entryOf(e).invocation).join(" ").slice(0, 400) })))
      if (!j.next || j.entries.length === 0) break
      from = j.next.nextOplogIndex
    }
    actorsOplog[agent] = entries
  }
await Promise.all(following)
writeFileSync(`golem-temp/deploy-check-${probe}-oplogs.json`, JSON.stringify({ actors: actorsOplog, trails, proofs: Object.fromEntries(oplogs) }))
const moverGone = async (mover) => (await fetch(`${api}/v1/components/${mover.startsWith("ShemOther") ? otherId : mainId}/workers/${encodeURIComponent(mover)}`, { headers: auth, signal: AbortSignal.timeout(10_000) })).status === 404
/** Golem's REST API behind a proxy, which answers a request whose method and path match `refuse` (tested on
 *  `"<METHOD> <path>"`) as `how` says: "500", or "never" (no answer at all; `onHeld(path)` is told). */
const proxy = async (refuse, how, onHeld = () => {}) => {
  const held = []
  const server = createServer(async (req, res) => {
    if (refuse.test(`${req.method} ${req.url}`)) {
      if (how === "never") { held.push(res); onHeld(req.url); return }
      res.writeHead(500); res.end("refused by the test's proxy"); return
    }
    const chunks = []
    for await (const c of req) chunks.push(c)
    try {
      const r = await fetch(`${api}${req.url}`, { method: req.method, headers: { authorization: req.headers.authorization ?? "", "content-type": req.headers["content-type"] ?? "application/json" }, body: chunks.length > 0 ? Buffer.concat(chunks) : undefined })
      res.writeHead(r.status, { "content-type": r.headers.get("content-type") ?? "application/json" })
      res.end(Buffer.from(await r.arrayBuffer()))
    } catch (e) { res.writeHead(502); res.end(String(e)) }
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => { for (const r of held) r.destroy(); server.closeAllConnections(); server.close() } }
}
/** Golem's REST API behind a proxy that runs `before(method, path, body)` ahead of sending on each request it matches
 *  (`match` tested on `"<METHOD> <path> <body>"`): `held`, a promise of each such request's answer. */
const delaying = async (match, before) => {
  const held = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = Buffer.concat(chunks)
    const go = async () => {
      if (match.test(`${req.method} ${req.url} ${body.toString("utf8")}`)) await before(req.method, req.url, body)
      const headers = { ...req.headers }
      for (const h of ["host", "content-length", "connection", "transfer-encoding", "expect", "keep-alive"]) delete headers[h]
      const r = await fetch(`${api}${req.url}`, { method: req.method, headers, body: chunks.length > 0 && req.method !== "GET" ? body : undefined })
      const back = {}
      r.headers.forEach((v, k) => { if (!["content-encoding", "content-length", "transfer-encoding", "connection"].includes(k)) back[k] = v })
      const out = Buffer.from(await r.arrayBuffer())
      try { res.writeHead(r.status, back).end(out) } catch { /* its caller is gone */ }
    }
    const job = go().catch((e) => { try { res.writeHead(502).end(String(e)) } catch { /* gone */ } })
    if (match.test(`${req.method} ${req.url} ${body.toString("utf8")}`)) held.push(job)
  })
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))
  return { url: `http://127.0.0.1:${server.address().port}`, held, close: () => { server.closeAllConnections(); server.close() } }
}
/** The running deploy's `kill(signal)` (deployOnce's). */
let killDeploy = () => {}
/** A deploy with its own probe value through scripts/deploy.mjs (`env` added to its environment; `onLine(line, child)`
 *  for each line it prints), given `limit` ms: its exit code, output, time, and when it was signalled, if it was. */
/** Golem's own calls on a deploy's movers (`names`) logged in its server log from byte `from`: each `create_worker` or
 *  `delete_worker` whose span names one of them, as `{ from, to }` (its logged end less its duration, and its end). */
const moverCalls = (from, names) => {
  if (serverLog.path === undefined || names.length === 0) return []
  const fd = openSync(serverLog.path, "r")
  try {
    const buffer = Buffer.alloc(Math.max(0, statSync(serverLog.path).size - from))
    readSync(fd, buffer, 0, buffer.length, from)
    const lines = buffer.toString("utf8").replace(/\x1b\[[0-9;]*m/g, "").split("\n"), out = []
    for (let k = 0; k < lines.length; k++) {
      const m = /^\s*(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z)\s.*Call to executor succeeded, duration_ms: (\d+),.*op: "(create_worker|delete_worker)"/.exec(lines[k])
      if (!m) continue
      let named = false
      for (let j = k + 1; j < lines.length && lines[j].trim() !== "" && !/^\s*\d{4}-\d\d-\d\dT/.test(lines[j]); j++)
        named ||= names.some((n) => lines[j].includes(n.replace(/"/g, '\\"')) || lines[j].includes(n))
      if (!named) continue
      const end = Date.parse(m[1]) + Number(m[1].split(".")[1].slice(3, 6).padEnd(3, "0")) / 1000
      out.push({ from: end - Number(m[2]), to: end })
    }
    return out
  } finally { closeSync(fd) }
}
const deployOnce = async (env, onLine = () => {}, limit = 300_000) => {
  let logAt = 0
  try { logAt = serverLog.path === undefined ? 0 : statSync(serverLog.path).size } catch { /* none */ }
  const p = Date.now()
  writeYaml(yaml.replace(/(\n {6}SHEM_GOLEM_API_TOKEN: [^\n]+)/g, `$1\n      SHEM_GOLEM_DEPLOY_PROBE: "${p}"`))
  const t = Date.now()
  let text = "", rest = "", signalled, made
  try {
    const child = spawn("node", ["scripts/deploy.mjs", ...where], { env: { ...process.env, ...env } })
    const kill = (signal) => { signalled ??= Date.now(); child.kill(signal) }
    killDeploy = kill
    child.stderr.on("data", (d) => { text += d })
    child.stdout.on("data", (d) => {
      text += d
      const lines = (rest + d).split("\n")
      rest = lines.pop()
      for (const l of lines) {
        // (when a mover's creation was answered: a signal waits for a creation already asked for)
        if (/: \S+\(.*\) (made|not made .*) in \d+ ms$/.test(l)) made = Date.now()
        onLine(l, kill)
      }
    })
    const killer = setTimeout(() => child.kill("SIGKILL"), limit)
    const code = await new Promise((resolve) => child.on("exit", (c, s) => resolve(c ?? s)))
    const ended = Date.now()
    clearTimeout(killer)
    // (`afterSignal`: from the signal, or from the answer to a mover's creation that came after it, to the exit, but
    // for the time Golem's server log shows it creating or deleting one of the deploy's movers then, `golemAfterSignal`:
    // a mover being made is deleted, and Golem took 9,914 ms to delete one whose creation it held, 2026-12-13)
    const since = signalled === undefined ? undefined : Math.max(signalled, made ?? 0)
    const golemAfterSignal = since === undefined ? 0 : Math.round(covered(moverCalls(logAt, [...text.matchAll(/loading revision \d+ with (.+)$/gm)].map((m) => m[1])), since, ended))
    return { code, text, ms: ended - t, afterSignal: since === undefined ? undefined : ended - since - golemAfterSignal, golemAfterSignal, signalled, ended,
      after: Number((/after deployment (\d+) became current/.exec(text) ?? /deployment (\d+) is current, its new revisions loaded/.exec(text))?.[1]) }
  } finally { writeYaml(yaml) }
}
const said2 = (r) => r.text.split("\n").filter((l) => /shem-golem deploy/.test(l)).join("; ").replace(/shem-golem deploy: /g, "").slice(-600)
const checkForward = async (name, f) => {
  try { const line = await f(); console.log(`ok - ${name}${line ? `: ${line}` : ""}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
const switchedForward = async (r, codes) => {
  if (!Number.isInteger(r.after)) throw new Error(`no new deployment became current (${r.code}): ${said2(r)}`)
  if (!codes.includes(r.code)) throw new Error(`exited ${r.code}, not ${codes.join(" or ")}: ${said2(r)}`)
  const now = await currentDeployment()
  if (now !== r.after) throw new Error(`deployment ${now} is current, not the new ${r.after}: ${said2(r)}`)
}
// STOPPED: how soon after a signal the script must have exited: it stops the `golem` command it runs, switches forward
// and deletes its movers (one REST call each, each taking milliseconds: the switch 3 ms to 12 ms measured), after any
// REST call already sent is answered. Measured (2026-12-12, one test run on the main server, five runs of this check
// on the second): 11 ms to 34 ms after SIGTERM in the 24 signalled exits that waited on no call (main: 15, 17, 21 and
// 34 ms); 19 ms (main) and 32 ms to 39 ms (second) after the answer to a mover's creation (deploy-signal-mover-made);
// and 1,554 ms after SIGTERM with the deployment call held 1.5 s by the proxy (deploy-signal-held-call-sent, main);
// 3 s is the slowest but the held one many times over, and well under the REST bound (30 s) a hung call would take.
const STOPPED = 3_000
await checkForward("deploy-fails-forward", async () => {
  const p = await proxy(/^GET .*\/agent-types/, "500")
  try { await switchedForward(await deployOnce({ SHEM_GOLEM_API_URL: p.url }), [1]) } finally { p.close() }
})
await checkForward("deploy-rest-bounded", async () => {
  const p = await proxy(/^GET .*\/agent-types/, "never")
  try {
    const r = await deployOnce({ SHEM_GOLEM_API_URL: p.url }, () => {}, 180_000)
    await switchedForward(r, [1])
    if (!/agent-types|aborted|timeout/i.test(r.text)) throw new Error(`it did not fail on the call that never answered: ${said2(r)}`)
  } finally { p.close() }
})
// (SIGTERM while a mover loads a staged revision, its deployment held: nothing becomes current, no mover is left)
await checkForward("deploy-signal-while-loading", async () => {
  let mover
  const before = await currentDeployment()
  const r = await deployOnce({}, (line, kill) => {
    const m = /: loading revision \d+ with (.+)$/.exec(line)
    if (m && mover === undefined) { mover = m[1]; kill("SIGTERM") }
  })
  if (mover === undefined) throw new Error(`no mover loaded a revision: ${said2(r)}`)
  if (r.code !== 130) throw new Error(`exited ${r.code}, not 130: ${said2(r)}`)
  if (!(r.afterSignal <= STOPPED)) throw new Error(`it exited ${r.afterSignal} ms after SIGTERM, over ${STOPPED} ms: ${said2(r)}`)
  const now = await currentDeployment()
  if (now !== before) throw new Error(`deployment ${now} is current, not the earlier ${before}: ${said2(r)}`)
  if (!(await moverGone(mover))) throw new Error(`the throwaway mover ${mover} is left`)
  return `exited ${r.afterSignal} ms after SIGTERM, deployment ${now} still current`
})
// (SIGTERM the moment it has switched back, while `golem deploy` may still run: acted on at once, not at its end; the
// load before the deployment made to fail, a proxy refusing the staged revision's metadata, so that it switches back)
await checkForward("deploy-signal-during-deploy", async () => {
  const p = await proxy(/^GET .*\/components\/[^/]+\/revisions\/\d+$/, "500")
  try {
    const r = await deployOnce({ SHEM_GOLEM_API_URL: p.url }, (line, kill) => { if (/switched back to deployment/.test(line)) kill("SIGTERM") })
    await switchedForward(r, [130])
    if (!(r.afterSignal <= STOPPED)) throw new Error(`it exited ${r.afterSignal} ms after SIGTERM, over ${STOPPED} ms: ${said2(r)}`)
    if (/loaded in .*before the switch/.test(r.text)) throw new Error(`it went on to load after SIGTERM: ${said2(r)}`)
    return `exited ${r.afterSignal} ms after SIGTERM`
  } finally { p.close() }
})
// (SIGTERM the moment its deployment is current, its revisions loaded before it: it exits at once, the new deployment
// current, its movers deleted)
await checkForward("deploy-signal-when-current", async () => {
  const r = await deployOnce({}, (line, kill) => { if (/is current, its new revisions loaded before it/.test(line)) kill("SIGTERM") })
  await switchedForward(r, [130])
  if (!(r.afterSignal <= STOPPED)) throw new Error(`it exited ${r.afterSignal} ms after SIGTERM, over ${STOPPED} ms: ${said2(r)}`)
  if (/answered in/.test(r.text)) throw new Error(`it went on after SIGTERM: ${said2(r)}`)
  const left = [...r.text.matchAll(/loading revision \d+ with (.+)$/gm)].map((m) => m[1])
  for (const mover of left) if (!(await moverGone(mover))) throw new Error(`the throwaway mover ${mover} is left`)
  return `exited ${r.afterSignal} ms after SIGTERM, deployment ${r.after} current, ${left.length} movers deleted`
})
// (SIGTERM while `golem deploy` runs, before it has made anything current: it is stopped at once, the script exits
// without loading, and the earlier deployment stays current)
await checkForward("deploy-signal-in-golem-deploy", async () => {
  const before = await currentDeployment()
  const r = await deployOnce({}, (line, kill) => { if (/Selected app:/.test(line)) kill("SIGTERM") })
  if (r.code !== 130) throw new Error(`exited ${r.code}, not 130: ${said2(r)}`)
  if (!(r.afterSignal <= STOPPED)) throw new Error(`it exited ${r.afterSignal} ms after SIGTERM, over ${STOPPED} ms: ${said2(r)}`)
  if (/loading revision|switched back|is current/.test(r.text)) throw new Error(`it went on after SIGTERM: ${said2(r)}`)
  const now = await currentDeployment()
  if (now !== before) throw new Error(`deployment ${now} is current, not the earlier ${before}`)
  return `exited ${r.afterSignal} ms after SIGTERM, deployment ${now} still current`
})
// (SIGTERM while the held call, its revisions loaded, is on its way to Golem: the test's proxy, between the script's and
// Golem, signals the script and sends the call on 1.5 s later, after the script has stopped watching. The deployment
// that call makes current is read again and said before the script exits; before, it exited saying nothing of it, the
// fifth audit)
await checkForward("deploy-signal-held-call-sent", async () => {
  const p = await delaying(/^POST \/v1\/envs\/[^/ ]+\/deployments /, async () => { killDeploy("SIGTERM"); await new Promise((r) => setTimeout(r, 1500)) })
  try {
    const r = await deployOnce({ GOLEM_BUILTIN_LOCAL_URL: p.url })
    await Promise.allSettled(p.held)
    if (p.held.length === 0) throw new Error(`the deploy's call never came: ${said2(r)}`)
    if (r.code !== 130) throw new Error(`exited ${r.code}, not 130: ${said2(r)}`)
    const now = await currentDeployment()
    const told = new RegExp(`deployment ${now} is current, its new revisions loaded before it|deployment ${now}, the one before the deploy, is still the current one`)
    if (!told.test(r.text)) throw new Error(`deployment ${now} is current, and it did not say so: ${said2(r)}`)
    if (!(r.afterSignal <= STOPPED)) throw new Error(`it exited ${r.afterSignal} ms after SIGTERM, over ${STOPPED} ms: ${said2(r)}`)
    return `deployment ${now} current and said, exited ${r.afterSignal} ms after SIGTERM`
  } finally { p.close() }
})
// (SIGTERM while a throwaway mover's creation is on its way to Golem: the test's proxy signals the script and sends the
// creation on 3 s later. The script awaits that creation's answer and then deletes the mover; before, it stopped the
// `golem agent new` making it, deleted a mover not yet made, and the creation made it after: left, the fifth audit)
await checkForward("deploy-signal-mover-made", async () => {
  const p = await delaying(/^POST \S*\/workers \S*shem-golem-deploy-/, async () => { killDeploy("SIGTERM"); await new Promise((r) => setTimeout(r, 3000)) })
  let mover
  try {
    const r = await deployOnce({ GOLEM_BUILTIN_LOCAL_URL: p.url, SHEM_GOLEM_API_URL: p.url })
    await Promise.allSettled(p.held)
    mover = /: loading revision \d+ with (.+)$/m.exec(r.text)?.[1]
    if (p.held.length === 0 || mover === undefined) throw new Error(`no mover's creation was asked for: ${said2(r)}`)
    if (r.code !== 130) throw new Error(`exited ${r.code}, not 130: ${said2(r)}`)
    if (!(await moverGone(mover))) throw new Error(`the throwaway mover ${mover} is left, made after its deletion: ${said2(r)}`)
    if (!(r.afterSignal <= STOPPED)) throw new Error(`it exited ${r.afterSignal} ms after its mover's creation was answered, over ${STOPPED} ms: ${said2(r)}`)
    return `the mover made 3 s after SIGTERM, then deleted; exited ${r.afterSignal} ms after its creation was answered`
  } finally {
    p.close()
    // (a mover left, deleted here)
    if (mover !== undefined && !(await moverGone(mover))) await fetch(`${api}/v1/components/${mover.startsWith("ShemOther") ? otherId : mainId}/workers/${encodeURIComponent(mover)}`, { method: "DELETE", headers: auth, signal: AbortSignal.timeout(10_000) }).catch(() => {})
  }
})
// (a mover's deletion that never answers: the switch forward has been made when it is asked, and the script exits
// within its REST bound, saying the mover is left, which this check then deletes)
await checkForward("deploy-forward-before-delete", async () => {
  let currentAtDelete
  const deleted = []
  const p = await proxy(/^DELETE .*\/workers\//, "never", (path) => { deleted.push(path); currentAtDelete ??= currentDeployment() })
  try {
    const r = await deployOnce({ SHEM_GOLEM_API_URL: p.url }, () => {}, 180_000)
    await switchedForward(r, [1])
    if (deleted.length === 0) throw new Error(`no mover's deletion was asked for: ${said2(r)}`)
    const then = await currentAtDelete
    if (then !== r.after) throw new Error(`deployment ${then} was current when the mover's deletion was asked for, not the new ${r.after}`)
    if (!/are left/.test(r.text)) throw new Error(`it did not say the movers are left: ${said2(r)}`)
    return `deployment ${then} current when its ${deleted.length} mover deletions were asked for; exited in ${r.ms} ms`
  } finally {
    p.close()
    // (the movers it could not delete, deleted here)
    for (const path of deleted) {
      const gone = await fetch(`${api}${path}`, { method: "DELETE", headers: auth, signal: AbortSignal.timeout(10_000) })
      if (!gone.ok && gone.status !== 404) { failed = true; console.log(`not ok - deploy-forward-before-delete: its mover ${path} could not be deleted (${gone.status})`) }
    }
  }
})
// (each mover's creation held HELD by the proxy before it reaches Golem, as Golem held one past 30 s while compiling a
// revision, 2026-12-13: the deploy still loads each new revision before its deployment is current. Bounded as a REST
// call, 30 s, the creation was given up and the deploy failed)
const HELD = 35_000
await checkForward("deploy-mover-creation-held", async () => {
  const p = await delaying(/^POST \/v1\/components\/[^/ ]+\/workers .*shem-golem-deploy-/, () => new Promise((r) => setTimeout(r, HELD)))
  try {
    const r = await deployOnce({ SHEM_GOLEM_API_URL: p.url })
    await switchedForward(r, [0])
    if (p.held.length === 0) throw new Error(`no mover's creation was held: ${said2(r)}`)
    if (!/loaded in .*before (the switch|its deployment)/.test(r.text)) throw new Error(`no revision was loaded before its deployment: ${said2(r)}`)
    return `${p.held.length} mover creations held ${HELD} ms each, every new revision loaded before its deployment; exited in ${r.ms} ms`
  } finally { p.close() }
})
process.exit(failed ? 1 : 0)
