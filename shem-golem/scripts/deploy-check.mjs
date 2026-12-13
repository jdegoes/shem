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
//     invoke` (no agent created).
// Golem holds agent creation while it compiles an uploaded revision or loads one, once its executor's component cache is
// full (up to 31.1 s measured: README, Deploy), so a router request can wait that long whatever Shem does. The checks
// hold Shem to Golem's own hold:
//   deploy-router-within-golem-hold: every request answered (200, its answer), and each router request (sent before
//     the deploy, during it or after) received by its router agent (its creation, Golem's) within FREE of its send, or
//     else proven Golem's wait from Golem's own server log: one creation of that router agent (by its id, which its
//     trace carries), begun within BEFORE of the send and ended within AFTER before the receipt, on the revision then
//     current;
//   deploy-router-shem-strict: each router request to an actor that exists, whenever it was sent, answered within
//     SHEM of its router's receipt of it (Shem's part, from its trace), its actor's move, if any, apart: no inbox or other
//     helper is made on its path (a call's own inbox, made per call before the pool inboxes, was held as long as the
//     router: README, Deploy);
//   deploy-router-pooled: each of those answered through a pool inbox;
//   deploy-nothing-held-after: each router request and probe sent after the deploy returned answered within SHEM: no
//     request waits for a load after it;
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
//     signal's bound (STOPPED) runs from the signal, or from the answer to a mover's creation already asked for.
//   deploy-pool-current, deploy-pool-history-bounded, deploy-pool-calls-nothing: after the deploy, the 16 pool inboxes
//     run the deployed revision, each one's oplog ends in a snapshot taken after its last invocation, and none of their
//     invocations since the deploy began called another agent or scheduled anything.
//   deploy-disconnect-interrupted, deploy-disconnect-slot-unheld: a fourth stream, once a second, a router request to
//     a method that never answers, its caller gone after DROPPED: each invocation is interrupted, and the router
//     requests whose calls share a pool inbox with a gone caller, after it went, keep within SHEM of Shem's part.
// DEPLOY=<script> deploys with another script instead (for example an earlier scripts/deploy.mjs), and PLAIN=1 with
// `golem deploy` alone, to show requests waiting for the load. SHEM_GOLEM_HTTP (default http://localhost:9006),
// SHEM_GOLEM_API_URL and SHEM_GOLEM_DEPLOY_ARGS (default -L) point it at another server. SHEM_GOLEM_SERVER_LOG names
// Golem's server log (by default, the file the process listening on the REST API's port writes its output to, found
// with lsof: `golem server run > <file> 2>&1`); a late router request fails if it cannot be read. The streams' results,
// each router agent's creation as logged among them, are written to golem-temp/deploy-check-<probe>.json.
import { execFile, execFileSync, spawn } from "node:child_process"
import { closeSync, mkdirSync, openSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"

const http = (process.env.SHEM_GOLEM_HTTP ?? "http://localhost:9006").replace(/\/+$/, "")
const base = `${http}/shem`
const where = (process.env.SHEM_GOLEM_DEPLOY_ARGS ?? "-L").split(" ").filter(Boolean)
// The figures below are recomputed from the kept checks in evidence/ (its README names the script for each).
// SHEM: Shem's part of each router request to an existing actor, its router's receipt to its answer's end, its
// actor's move apart. Measured (2026-12-12) with the pool inboxes: at most 3,277 ms in 18 of 19 kept checks (4,119
// such requests, evidence/scripts/shem-part.cjs); in the nineteenth, 9.8 s to 15.3 s for seven requests to one actor
// whose invocation Golem paused for 14.2 s between two host calls (README, Pool inboxes), which this check fails on;
// before the pool, up to 17.7 s (a call's own inbox, held with the router agents). 5 s is 3,277 ms and half again.
// EXISTING: an invocation of an existing agent through `golem agent invoke`, the CLI's own start included. Measured: at
// most 560 ms over 7,169 invocations in the kept checks (evidence/scripts/receipts.cjs); 1.5 s is that more than twice
// over, still far under a hold.
// FREE, BEFORE, AFTER: a router agent's creation is Golem's, and Golem releases the creations it holds in batches, not
// in the order asked, and not always with the probes held beside it: router #86 of check 1797073701519 on the main
// server, sent at +11.93 s, was received at +27.06 s, while the probe sent with it, and 87 others, were answered from
// +19.9 s to +21.0 s; Golem logged its router agent's `create_worker` as taking 15,067 ms, from 3.9 ms after the send to 59.1 ms
// before the receipt (evidence/scripts/time-matched.cjs). So a request received over FREE (3 s) after its send passes
// only on Golem's own record of that wait: the one `create_worker` logged for its router agent began within BEFORE of
// the send and ended within AFTER before the receipt, and its router was on the revision current when Golem began it
// (a router Golem made on a revision not yet loaded, router #32 of two test runs in the deploy's switch window, before
// scripts/deploy.mjs held the deployment until its revisions were loaded, fails: README, Deploy). Without the log, or a
// match, it fails. FREE is where that proof starts to be asked for, not a bound on Shem: receipts within it came at most
// 2,977 ms after their send in the 22 kept checks with traced routers (evidence/scripts/receipts.cjs), some of them a
// hold Golem released within 3 s. BEFORE and AFTER: matched by agent id in the 7 kept checks whose traces carry it
// (1,268 requests, 135 of them received over 3 s after their send; evidence/scripts/margins.cjs), Golem began each
// creation 1.1 ms to 32.2 ms after the send and the router received the request 9.6 ms to 684.7 ms after the creation's
// logged end; matched by time in the 10 earlier ones (874 requests received over 3 s after their send;
// evidence/scripts/time-matched.cjs), 1.5 ms to 40.1 ms (BEFORE, 60 ms, is that and half again) and 59.1 ms to 828 ms
// (a batch of released creations starts together; AFTER, 1.25 s, is that and half again), but for router #49 of check
// 1797064074738, received 9.0 s after its match's logged end, which this check fails.
// TAIL: how long the streams go on after the deploy returns: 4 s, longer than the 3,277 ms that Shem's part took at
// most, so requests sent in it are answered within it and a request held for a load after the deploy shows (with `golem
// deploy` alone, PLAIN=1, requests sent in the first second after it waited 5.2 s to 37.3 s on the second server).
const SHEM = 5000, EXISTING = 1500, EVERY = 200, FREE = 3000, BEFORE = 60, AFTER = 1250, TAIL = 4000, DROPPED = 1500
const yaml = readFileSync("golem.yaml", "utf8")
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
  return { kind, i, at: t, status: x.status, ok: ok(x.status, text), text: text.slice(0, 200), ms: Date.now() - t, headersAt, ...(trace ? { trace: JSON.parse(trace), t0: Number(x.headers.get("x-shem-trace-t0")), agent: x.headers.get("x-shem-trace-agent") ?? undefined } : {}) }
})
  .catch((e) => ({ kind, i, at: t, status: 0, ok: false, text: String(e), ms: Date.now() - t }))
// (a slow router request's trail, for its account if it fails: each router request carries its own idempotency key,
// which its actor's invocation carries; once one has waited 6 s, and every 4 s after while it waits, the tail of its
// actor's oplog is read (to find the handle of its call), and its call's inbox's metadata and oplog, the last read of
// each kept, since a call's helpers are deleted two seconds after it ends. The reads are made one at a time, 250 ms
// apart, so as not to load the server: a first version, which read every slow request's whole actor oplog every 2 s
// at once, lengthened the release of the requests Golem held by about 3 s)
const trailApi = (process.env.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
const trailAuth = { authorization: `Bearer ${process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}` }
const idOf = (name) => { const o = execFileSync("golem", ["component", "get", ...where, name, "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(o.slice(o.indexOf("{"))).componentId }
const trailIds = { main: idOf("shemgolem:effect-main"), other: idOf("shemgolem:effect-other") }
// (an oplog entry's body; Golem leaves out one over a size, giving only its type, time and size)
const entryOf = (e) => e.entry ?? { type: e.entryType, timestamp: e.timestamp, omitted: e.size }
const stringsIn = (x, out = []) => { if (typeof x === "string") out.push(x); else if (x && typeof x === "object") for (const v of Object.values(x)) stringsIn(v, out); return out }
const restJson = (path) => fetch(`${trailApi}/v1/${path}`, { headers: trailAuth, signal: AbortSignal.timeout(10_000) }).then((r) => r.status === 200 ? r.json() : undefined, () => undefined)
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
const probeRequest = (i, t = Date.now()) => timed("probe", i, t, fetch(`${http}/deploy-probe/ping`, { method: "POST", body: "{}", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(60_000) }),
  (status, text) => status === 200 && text === '"pong"')
const existing = (i, agent, t = Date.now()) => new Promise((resolve) => execFile("golem", ["agent", "invoke", ...where, agent, "exists"], { encoding: "utf8", timeout: 60_000 },
  (e, out, err) => resolve({ kind: "existing", i, at: t, status: e ? 1 : 200, ok: !e && /true/.test(out), text: `${out}${err}`.slice(-200), ms: Date.now() - t })))

// (the streams, from before the deploy until TAIL after it)
const results = []
let streaming = true
const streams = [
  (async () => { for (let i = 0; streaming; i++) { results.push(request(i)); await new Promise((r) => setTimeout(r, EVERY)) } })(),
  (async () => { for (let i = 0; streaming; i++) { results.push(probeRequest(i)); await new Promise((r) => setTimeout(r, EVERY)) } })()
]
// (the pool made before the deploy: the first 2 * POOL router requests; then the loops of `exists`, on two actors of
// their own, made before it too: an actor runs one invocation at a time, so on a pool actor `exists` would wait behind
// the router requests a hold released to it at once, which is that actor's queue, not a hold of existing agents)
const own = [actorOf(0, POOL), actorOf(1, POOL)]
for (const a of own) await fetch(`${base}/${a.path}`, { method: "POST", body: JSON.stringify(a.body), signal: AbortSignal.timeout(60_000) }).then((r) => r.text())
await new Promise((r) => setTimeout(r, (2 * POOL + 2) * EVERY))
for (const agent of own.map((a) => a.agent))
  streams.push((async () => { for (let i = 0; streaming; i++) { const x = existing(i, agent); results.push(x); await x; await new Promise((r) => setTimeout(r, EVERY)) } })())
// (callers that go away: once a second, a router request to `hangs.hang`, which never answers, its caller gone after
// DROPPED; its pool inbox's watch must interrupt it, and the router requests of the same pool slot must not wait for
// that: deploy-disconnect-interrupted, deploy-disconnect-slot-unheld)
const hangsPath = `hangs/${encodeURIComponent(`arg:{"run":${probe}}`)}`
const hangsAgent = `ShemHangs(${JSON.stringify(`arg:{"run":${probe}}`)})`
await fetch(`${base}/${hangsPath}/open`, { method: "POST", signal: AbortSignal.timeout(60_000) }).then((r) => r.text())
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
const api = (process.env.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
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
writeFileSync("golem.yaml", patched)
const deployStarted = Date.now()
try {
  const child = process.env.PLAIN
    ? spawn("golem", ["deploy", "-Y", ...where])
    : spawn("node", [process.env.DEPLOY ?? "scripts/deploy.mjs", ...where])
  child.stdout.on("data", (d) => {
    out += d
    // (when this check saw the new deployment current, loaded: before it, the earlier deployment's revision is current)
    if (currentSeen === undefined && /is current, its new revisions loaded before it|switched to deployment \d+ in/.test(out)) currentSeen = Date.now()
  })
  child.stderr.on("data", (d) => { err += d })
  code = await new Promise((resolve) => child.on("exit", (c) => resolve(c ?? 1)))
}
finally { writeFileSync("golem.yaml", yaml) }
const deployEnded = Date.now()
await new Promise((r) => setTimeout(r, TAIL))
streaming = false
await Promise.all(streams)
const all = await Promise.all(results)
const revisionAfter = await mainRevisionOf(await currentDeployment())
// (each router agent's creation in Golem's log: its `create_worker` call's end, logged with its duration, and the agent
// it made, named in the span lines under it; `{ end, ms }` by agent, each agent's creations in order)
const creations = new Map()
let logRead
try {
  if (serverLog.path === undefined) throw new Error(serverLog.why)
  const fd = openSync(serverLog.path, "r")
  try {
    const size = statSync(serverLog.path).size, buffer = Buffer.alloc(Math.max(0, size - logFrom))
    readSync(fd, buffer, 0, buffer.length, logFrom)
    const lines = buffer.toString("utf8").replace(/\x1b\[[0-9;]*m/g, "").split("\n")
    for (let k = 0; k < lines.length; k++) {
      const m = /^\s*(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d+Z)\s.*Call to executor succeeded, duration_ms: (\d+),.*op: "create_worker"/.exec(lines[k])
      if (!m) continue
      let agent
      for (let j = k + 1; j < lines.length && lines[j].trim() !== "" && !/^\s*\d{4}-\d\d-\d\dT/.test(lines[j]); j++)
        agent ??= /name: "((?:[^"\\]|\\.)*)" \}\)/.exec(lines[j])?.[1]
      if (agent === undefined) continue
      const end = Date.parse(m[1]) + Number(m[1].split(".")[1].slice(3, 6).padEnd(3, "0")) / 1000
      creations.set(agent, [...(creations.get(agent) ?? []), { end, ms: Number(m[2]) }])
    }
    logRead = { path: serverLog.path, bytes: buffer.length, creations: creations.size }
  } finally { closeSync(fd) }
} catch (e) { logRead = { why: String(e?.message ?? e).split("\n")[0] } }
// (a router's creation as Golem logged it: when Golem began it, `start`, and ended it, against its send and receipt)
for (const x of all)
  if (x.kind === "router" && x.agent !== undefined) {
    const c = creations.get(x.agent)
    if (c !== undefined && c.length === 1) x.creation = { start: c[0].end - c[0].ms, end: c[0].end, ms: c[0].ms }
    else if (c !== undefined) x.creation = { many: c.length }
  }
mkdirSync("golem-temp", { recursive: true })
writeFileSync(`golem-temp/deploy-check-${probe}.json`, JSON.stringify({ deployStarted, deployEnded, currentSeen, revisionBefore, revisionAfter, logRead, out, results: all }))

const said = out.split("\n").filter((l) => l.startsWith("shem-golem deploy:")).map((l) => l.slice(19)).join("; ")
if (code !== 0) { console.log(`not ok - deploy-loads: the deploy failed: ${said} ${err.slice(-500)}`.replace(/\n/g, " ")); process.exit(1) }

let failed = false
const report = (name, wrong, line) => {
  if (wrong.length === 0) console.log(`ok - ${name}: ${line}`)
  else { failed = true; console.log(`not ok - ${name}: ${line}; ${wrong.length} wrong: ${wrong.slice(0, 6).join(", ")}`) }
}
const of = (kind) => all.filter((x) => x.kind === kind)
const probes = of("probe")
const at = (x) => `+${x.at - deployStarted} ms`
const longest = (xs) => xs.length === 0 ? "none" : `${Math.max(...xs.map((x) => x.ms))} ms`
const during = (xs) => xs.filter((x) => x.at >= deployStarted && x.at <= deployEnded)
const after = (xs) => xs.filter((x) => x.at > deployEnded)
const deployLine = `the ${deployEnded - deployStarted} ms deploy`

// (why a router request's wait, from its send to its router agent's receipt of it, is not proven Golem's: `undefined`
// once it is. Proven: Golem's server log has one creation of its router agent, which Golem began within BEFORE of the
// send and ended within AFTER before the receipt, so that its logged duration covers the wait but for those margins; and
// the router was on the revision current when Golem began it, the earlier one before this check saw the new deployment
// current, the new one after)
const golemsWait = (x) => {
  if (logRead.path === undefined) return `Golem's server log could not be read (${logRead.why})`
  if (x.agent === undefined) return "its router agent's id is not in its trace"
  if (x.creation === undefined) return `no creation of its router agent ${x.agent} in Golem's server log`
  if (x.creation.many !== undefined) return `${x.creation.many} creations of its router agent ${x.agent} in Golem's server log`
  const { start, end, ms } = x.creation
  if (!(start >= x.at - BEFORE && start <= x.at + BEFORE) || !(end <= x.t0 && end >= x.t0 - AFTER))
    return `its router agent's creation (${ms} ms, logged from ${Math.round(start - x.at)} ms to ${Math.round(end - x.at)} ms after its send) does not cover its wait (${x.t0 - x.at} ms) within ${BEFORE} ms before and ${AFTER} ms after`
  const rev = /router rev (\d+)/.exec(x.trace.find(([s]) => s.startsWith("actor-metadata rev "))?.[0] ?? "")?.[1]
  const current = currentSeen !== undefined && start > currentSeen ? revisionAfter : revisionBefore
  if (rev === undefined) return "its router's revision is not in its trace"
  if (String(current) !== rev) return `its router was on revision ${rev}, not ${current}, current when Golem began it`
  return undefined
}
// deploy-router-within-golem-hold, deploy-router-shem-strict, deploy-router-pooled (each router request's trace: when
// its router agent received it, `t0`, and its steps from there; see `timed`)
{
  const wrong = all.filter((x) => !x.ok).map((x) => `${x.kind} #${x.i} at ${at(x)}: ${x.status} ${x.text.slice(0, 80)}`)
  // (every router request, those sent before the deploy began included: one sent just before it can be received during
  // it, and is held to the same bound; before, only those sent during it were checked)
  const routers = of("router")
  const shem = [], unpooled = []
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
    if (own > SHEM) shem.push(`router #${x.i} at ${at(x)}: Shem's part ${own} ms, over ${SHEM} ms (its headers ${x.headersAt - x.t0} ms after its receipt)`)
    if (x.trace.some(([s]) => / in pool-\d+-\d+\)$/.test(s))) pooled++
    else unpooled.push(`router #${x.i} at ${at(x)}: its call had an inbox of its own (${x.trace.filter(([s]) => s.startsWith("invoke: sent") || s.startsWith("pool:")).map(([s]) => s).join("; ")})`)
  }
  report("deploy-router-within-golem-hold", wrong, `${routers.length} router requests (${routers.filter((x) => x.at < deployStarted).length} sent before ${deployLine}, the rest during it and after) and ${during(probes).length} probes during it; the longest router request ${longest(routers)}, probe ${longest(during(probes))}; ${proven} received later, each proven Golem's from its server log, the others within ${worstFree} ms (bound ${FREE} ms)`)
  report("deploy-router-shem-strict", shem, `${existing} requests to existing actors, Shem's part at most ${worstShem} ms (bound ${SHEM} ms, moves apart)`)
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
  while (Date.now() < until) {
    open = await fetch(`${base}/${hangsPath}/open`, { method: "POST", signal: AbortSignal.timeout(10_000) }).then((r) => r.text()).then(Number, () => -1)
    if (open === 0) break
    await new Promise((r) => setTimeout(r, 1000))
  }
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
    if (handle !== undefined && slot !== undefined && /\\?"method\\?":\\?"hang/.test(e.input) && !calls.has(handle)) calls.set(handle, { slot, t: Date.parse(e.t) })
  }
  // (each dropped call's interruption, the end wire Shem's watch sends the actor: on a failure, which calls have none)
  const ends = new Map()
  for (const h of calls.keys()) {
    const e = entries.find((x) => x.input.includes(h) && /\\?"t\\?":\\?"end\\?"/.test(x.input))
    if (e !== undefined) ends.set(h, Date.parse(e.t))
  }
  const unended = [...calls].filter(([h]) => !ends.has(h)).map(([h, c]) => `${h} in ${c.slot}, sent at ${at({ at: c.t })}: no end wire`)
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
  const slow = sharing.filter((x) => x.shemPart > SHEM).map((x) => `router #${x.i} at ${at(x)}: Shem's part ${x.shemPart} ms, over ${SHEM} ms`)
  if (answered.length > 0) slow.push(`${answered.length} hang requests answered: ${answered.join(", ").slice(0, 120)}`)
  if (calls.size === 0) slow.push("no hang call found in the hangs actor's oplog (the case was not made)")
  else if (goneIn.size === 0) slow.push("no caller went away during the deploy (the case was not made)")
  else if (sharing.length === 0) slow.push("no router request shared a pool inbox with a gone caller after it went (the case was not made)")
  report("deploy-disconnect-slot-unheld", slow, `${calls.size} dropped calls in ${new Set([...calls.values()].map((c) => c.slot)).size} pool slots (${goneIn.size} slots with a caller gone during the deploy); ${sharing.length} router requests through those slots after, Shem's part at most ${sharing.length === 0 ? "none" : `${Math.max(...sharing.map((x) => x.shemPart))} ms`} (bound ${SHEM} ms)`)
}
// deploy-nothing-held-after
{
  const xs = [...after(of("router")), ...after(probes)]
  report("deploy-nothing-held-after", xs.filter((x) => x.ms > SHEM).map((x) => `${x.kind} #${x.i} at ${at(x)}: ${x.ms} ms`),
    `${xs.length} requests in the ${TAIL} ms after it returned, the longest ${longest(xs)} (bound ${SHEM} ms)`)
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
writeFileSync(`golem-temp/deploy-check-${probe}-oplogs.json`, JSON.stringify({ actors: actorsOplog, trails }))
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
const deployOnce = async (env, onLine = () => {}, limit = 300_000) => {
  const p = Date.now()
  writeFileSync("golem.yaml", yaml.replace(/(\n {6}SHEM_GOLEM_API_TOKEN: [^\n]+)/g, `$1\n      SHEM_GOLEM_DEPLOY_PROBE: "${p}"`))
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
    // (`afterSignal`: from the signal, or from the answer to a mover's creation that came after it, to the exit)
    return { code, text, ms: ended - t, afterSignal: signalled === undefined ? undefined : ended - Math.max(signalled, made ?? 0), signalled, ended,
      after: Number((/after deployment (\d+) became current/.exec(text) ?? /deployment (\d+) is current, its new revisions loaded/.exec(text))?.[1]) }
  } finally { writeFileSync("golem.yaml", yaml) }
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
process.exit(failed ? 1 : 0)
