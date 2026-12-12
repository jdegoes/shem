// A deploy through scripts/deploy.mjs (`npm run deploy`), with both components given a new revision without a new
// build (a probe variable in golem.yaml's component env, put back after the deploy). Three streams run from before the
// deploy until `TAIL` after it returns, each sending every `EVERY`:
//   - router: a call through Shem's router to one of eight actors of one component or the other, made before the deploy
//     (so moved to the new revision after it, as a user's agents are). Every request through the router creates one
//     agent, its own ephemeral one; its call is answered through one of the router component's pool inboxes, made by the
//     deploy (`pool`, src/shem-golem.ts), not on its path;
//   - probe: a request to `DeployProbe` (src/deploy-probe.ts), an ephemeral agent through the same gateway that runs no
//     Shem code: Golem's own agent creation, the yardstick;
//   - existing: `exists` invoked on two actors' agents of their own, made before the deploy, through `golem agent
//     invoke` (no agent created).
// Golem holds agent creation while it compiles an uploaded revision or loads one, once its executor's component cache is
// full (up to 31.1 s measured: README, Deploy), so a router request can wait that long whatever Shem does. The checks
// hold Shem to Golem's own hold:
//   deploy-router-within-golem-hold: every request answered (200, its answer), and each router request sent during the
//     deploy received by its router agent (its creation, Golem's) within FREE of its send, or else proven Golem's wait
//     from Golem's own server log: one creation of that router agent (by its id, which its trace carries), begun
//     within BEFORE of the send and ended within AFTER before the receipt, on the revision then current;
//   deploy-router-shem-strict: each router request to an actor that exists, during the deploy and after, answered within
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
// SHEM: Shem's own time for a router call when Golem holds nothing (no probe within 250 ms of it, or of its send
// time plus one second, over 300 ms), its actor's move to the new revision after the deploy included. Measured (2026-12-12,
// scripts in the deploy-hold evidence, shemtime.mjs): at most 3,268 ms on a freshly started second server (73 such
// requests), 3,196 ms on that server after 59 revisions (171), and at most 2.7 s on the main server in nine deploys
// before any upload; 5 s is that worst case plus half again. With the pool inboxes it also bounds Shem's part of each
// request to an existing actor during a deploy, its receipt to its answer's end: at most 3,277 ms in four deploys on the
// main server (2026-12-12, 706 such requests), and up to 17.7 s before them (a call's own inbox, held with the router
// agents); once since, 15.3 s for seven requests to one actor whose invocation Golem paused (README, Pool inboxes).
// EXISTING: an invocation of an existing agent through `golem agent invoke`, the CLI's own start included. Measured: at
// most 0.44 s over 3,056 invocations in four deploys on the main server (2026-12-12), 108 ms and 351 ms in two runs of
// this check on the second server; 1.5 s is the worst measured three times over, still far under a hold (5 s to 25.7 s
// measured for router requests in those deploys).
// FREE, BEFORE, AFTER: a router agent's creation is Golem's, and Golem releases the creations it holds in batches, not
// in the order asked, and not always with the probes held beside it: router #86 of a deploy on the main server
// (2026-12-12), sent at +11.93 s, was received at +27.06 s, while the probe sent with it and 78 others were answered at
// +20.1 s; Golem logged its router agent's `create_worker` as taking 15,067 ms, from 3.9 ms after the send to 59.1 ms
// before the receipt. So a request received over FREE (3 s) after its send passes only on Golem's own record of that
// wait: the one `create_worker` logged for its router agent began within BEFORE of the send and ended within AFTER
// before the receipt, and its router was on the revision current when Golem began it (a router Golem made on a revision
// not yet loaded, router #32 of two test runs in the deploy's switch window, before scripts/deploy.mjs held the
// deployment until its revisions were loaded, fails: README, Deploy). Without the log, or a match, it fails. FREE:
// receipts came at most 1,961 ms after their send outside Golem's holds over ten traced deploys (most under 1.2 s; FREE
// is that and half again). BEFORE and AFTER: measured on the main server's log (2026-12-12) for the 875 router
// requests received over 3 s after their send in 11 earlier deploy checks, each matched by time (their traces then
// carried no agent id) to the one ShemHttp creation begun within 100 ms after its send and ended last before its
// receipt: Golem began it 1.5 ms to 40.1 ms after the send (most under 6 ms; BEFORE, 60 ms, is that and half again),
// and the router received the request 19.8 ms to 828 ms after its logged end (most 0.5 s to 0.8 s: a batch of
// released creations starts together; AFTER, 1.25 s, is that and half again). One did not fit: router #49 of a deploy
// before the pool inboxes, received 9.0 s after its creation's logged end; this check fails such a request.
// TAIL: how long the streams go on after the deploy returns: 4 s, longer than the 3,268 ms that Shem's own time took at
// most, so requests sent in it are answered within it and a request held for a load after the deploy shows (with `golem
// deploy` alone, PLAIN=1, requests sent in the first second after it waited 5.2 s to 37.3 s on the second server).
const SHEM = 5000, EXISTING = 1500, EVERY = 200, FREE = 3000, BEFORE = 60, AFTER = 1250, TAIL = 4000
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
const stringsIn = (x, out = []) => { if (typeof x === "string") out.push(x); else if (x && typeof x === "object") for (const v of Object.values(x)) stringsIn(v, out); return out }
const restJson = (path) => fetch(`${trailApi}/v1/${path}`, { headers: trailAuth, signal: AbortSignal.timeout(10_000) }).then((r) => r.status === 200 ? r.json() : undefined, () => undefined)
/** One page of an agent's oplog from `from`, each entry with its strings (undefined: not read, the agent gone). */
const oplogPage = async (comp, agent, from) => (await restJson(`components/${comp}/workers/${encodeURIComponent(agent)}/oplog?count=200&from=${from}`))?.entries
  .map((e) => ({ i: e.oplogIndex, t: e.entry.timestamp, type: e.entry.type, method: e.entry.methodName ?? e.entry.functionName, input: stringsIn(e.entry.invocation ?? e.entry.request ?? e.entry.response ?? "").join(" ").slice(0, 600) }))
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
      const tail = am === undefined ? undefined : await oplogPage(comp, a.agent, Math.max(1, Number(am.lastOplogIndex) - 150))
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
  const routers = [...during(of("router")), ...after(of("router"))]
  const shem = [], unpooled = []
  let proven = 0, worstFree = 0, worstShem = 0, pooled = 0, existing = 0
  for (const x of routers) {
    if (x.trace === undefined) { wrong.push(`router #${x.i} at ${at(x)}: no trace (is SHEM_GOLEM_TRACE "1" in golem.yaml?)`); continue }
    const step = (prefix) => x.trace.find(([s]) => s.startsWith(prefix))
    const waited = x.t0 - x.at
    if (during([x]).length > 0) {
      if (waited <= FREE) worstFree = Math.max(worstFree, waited)
      else {
        const why = golemsWait(x)
        if (why === undefined) proven++
        else wrong.push(`router #${x.i} at ${at(x)}: received after ${waited} ms, over ${FREE} ms, and not proven Golem's: ${why}`)
      }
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
    if (own > SHEM) shem.push(`router #${x.i} at ${at(x)}: Shem's part ${own} ms, over ${SHEM} ms (its headers ${x.headersAt - x.t0} ms after its receipt)`)
    if (x.trace.some(([s]) => / in pool-\d+-\d+\)$/.test(s))) pooled++
    else unpooled.push(`router #${x.i} at ${at(x)}: its call had an inbox of its own (${x.trace.filter(([s]) => s.startsWith("invoke: sent") || s.startsWith("pool:")).map(([s]) => s).join("; ")})`)
  }
  report("deploy-router-within-golem-hold", wrong, `${routers.length} router requests and ${during(probes).length} probes during ${deployLine} and after; the longest router request ${longest(routers)}, probe ${longest(during(probes))}; ${proven} received later, each proven Golem's from its server log, the others within ${worstFree} ms (bound ${FREE} ms)`)
  report("deploy-router-shem-strict", shem, `${existing} requests to existing actors, Shem's part at most ${worstShem} ms (bound ${SHEM} ms, moves apart)`)
  report("deploy-router-pooled", unpooled, `${pooled} of ${existing} requests to existing actors answered through the pool inboxes`)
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
      entries.push(...j.entries.map((e) => ({ i: e.oplogIndex, t: e.entry.timestamp, type: e.entry.type, method: e.entry.methodName ?? e.entry.functionName, input: strings(e.entry.invocation).join(" ").slice(0, 400) })))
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
/** A deploy with its own probe value through scripts/deploy.mjs (`env` added to its environment; `onLine(line, child)`
 *  for each line it prints), given `limit` ms: its exit code, output, time, and when it was signalled, if it was. */
const deployOnce = async (env, onLine = () => {}, limit = 300_000) => {
  const p = Date.now()
  writeFileSync("golem.yaml", yaml.replace(/(\n {6}SHEM_GOLEM_API_TOKEN: [^\n]+)/g, `$1\n      SHEM_GOLEM_DEPLOY_PROBE: "${p}"`))
  const t = Date.now()
  let text = "", rest = "", signalled
  try {
    const child = spawn("node", ["scripts/deploy.mjs", ...where], { env: { ...process.env, ...env } })
    const kill = (signal) => { signalled ??= Date.now(); child.kill(signal) }
    child.stderr.on("data", (d) => { text += d })
    child.stdout.on("data", (d) => {
      text += d
      const lines = (rest + d).split("\n")
      rest = lines.pop()
      for (const l of lines) onLine(l, kill)
    })
    const killer = setTimeout(() => child.kill("SIGKILL"), limit)
    const code = await new Promise((resolve) => child.on("exit", (c, s) => resolve(c ?? s)))
    const ended = Date.now()
    clearTimeout(killer)
    return { code, text, ms: ended - t, afterSignal: signalled === undefined ? undefined : ended - signalled,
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
// and deletes its movers (one REST call each, each taking milliseconds: the switch 3 ms to 12 ms measured). Measured:
// 9 ms to 20 ms after SIGTERM in the three signal checks, in two runs on the second server (2026-12-12); 3 s is a
// hundred times the slowest, and well under the REST bound (30 s) a hung call would take.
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
