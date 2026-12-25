// Ticket 13 (decision 409) on Golem: deploys with work in flight, each a new revision of this component built from
// another version of ticket 13's actors (src/deploys-app.ts: this script writes src/deploys-version.ts, runs `golem
// build` and `node scripts/deploy.mjs -L`, whose step 5 moves the actors' agents to the new revision), on a throwaway
// server (scripts/golem-server.mjs); callers reach the actors over HTTP, through Shem's router. The deploys, in turn:
//
//   v1            A, B and E each take a state (n = 5) and open invocations of `hold` and `watch` (kept by receipts),
//                 each with an element of watch; H's `hold` is asked for by an actor (dplholder), and stays open.
//                 And, for how Golem moves agents (the review of ticket 13's live questions): S1 and S2 take a state,
//                 S2 a `triggerAt` of `add` due after the next deploy; a function call is left running (`F`, which never
//                 ends in v1), and another is kept for later by `triggerAt`; `BULK` more actors each take a state. (An
//                 actor's agent is idle between its turns, never suspended: interrupting it through the REST API left
//                 it idle, so its update is applied at once, ahead of anything queued after it.) And a waker's wake-up of
//                 another Shem protocol, sent to an actor, is refused and said (DG12).
//   compatible    a field added (and, on Golem only, `version` triggers the caller, which v1's card does not reach):
//                 S1's update is applied before its next message (DG5); S2's scheduled call runs once, on the code
//                 S2 had when it fired, and one armed after the move on the new (DG6); the running function call is
//                 left on its code (DG7); the kept function call (in a timer agent, decision 599) runs once, on the code
//                 of the pooled worker that ran it, and one kept after the move on the new (DG9); S1, updated, triggers the caller, so its card came with its code (DG10); and every actor is
//                 moved by the deploy, which says in how long (DG11); K's call and stream, made with keys on v1, are
//                 the same calls under the new code: the call made again with its key hears the kept end, the stream
//                 attaches while it runs and hears its kept end after (DG16, decision 714).
//   dropped       a field removed without a transform: A is not hosted (DG1: its calls and its open invocations'
//                 receipts end Unavailable, naming its state), its snapshot left as it was.
//   droppedFixed  the field removed with a transform: A is hosted again, its state as before the refused deploy (DG2);
//                 E, untouched since v1, runs the new code with its state, its open hold ended by the new code and its
//                 open watch going on under it, its elements from both codes (DG3).
//   removed       `hold` removed: B's open invocation of it, and H's request of it by an actor, end Unavailable "no such
//                 method hold", and so does a new call of it from a caller with the earlier definition over HTTP
//                 (DG4); the rest of B goes on.
//   compatible, across a protocol change (DG13, decision 669): the skew build of `compatible` (this Shem at the
//                 previous protocol, test only) deployed and moved to, a timer and a receipt left at that protocol, then
//                 `compatible` at this one, with calls made all through its deploy: no Shem agent of any type behind but
//                 those its move names mid-invocation; each call answered or refused by name, none waiting on; the
//                 record there after the move and gone past its retention; the timer fired once after it, on the new
//                 code, its waker named asleep by the move. And under decision 670's gate (both deploys cross the
//                 protocol): the deploy shuts the gate, drains and lifts it; a call in flight when it shuts answers;
//                 calls while it is shut are refused 503 Deploying with a Retry-After; a timer due while it is shut
//                 fires once after it lifts. Each agent the move names mid-invocation is on the new revision once
//                 that invocation has ended (mutant `mid-unasked`), or is a waker asleep in a wake due past the
//                 check, read from its input, its update to the revision pending (decision 675: an actor's first
//                 waker sleeps through a submitted call's record's 24 h retention); no wake-up is queued behind such a
//                 sleep due before it ends, Q13's timer, set after its first waker is asleep, taken by the next waker
//                 (mutant `timer-behind-sleeper`). The move takes an owner and its wakers as one
//                 unit (decision 672: mutant `actor-moves-alone`, the kept timer never firing).
//   (DG14, decision 670: the gate's secret set by hand: a lease never renewed stops gating once it ends; code past the
//                 protocol the agents were moved to refuses 503 Deploying until the move is recorded)
//   (DG15, decision 674: the skew build and `compatible` deployed again, then rolled back to the skew build with a call
//                 in flight: its gate shut and drained before the switch, and fail closed from the switch until the move
//                 has finished, its process stopped past the gate's lease; the router answering again after)
//   (DG15K, decision 677: in that rollback, a waker of this protocol held in its wake through the switch and the move,
//                 above the target: once the gate lifts with `kept` its revision, it finishes its wake on its own code,
//                 saying so as the gate read it, then takes its update to the target, the timer firing once; held again
//                 by a gate shut by hand, it says the target's revision. Mutants `kept-ignored`, `kept-excludes-queued`)
//   (DG17, decision 674: `compatible` deployed again, then rolled back to the skew build, its process killed after its
//                 switch: the target's routers refuse 503 Deploying past the gate's lease; the rollback run again,
//                 naming the deployment now current, finishes the move and lifts the gate)
//   (DG16, decision 670: an actor's timer held behind a gate shut by hand for 20 s and for 60 s: its waker's queue the
//                 same after either, no wake-up during it, one add)
//   v1            put back (the version the rest of the suite runs), whatever this script's end, with
//                 `--skip-agent-updates`: the deploy says it skipped the step, and the agents stay on the revision
//                 before (DG8).
//
// Each version's cards are made (`npm run cards`) and written into golem.yaml before its build, and golem.yaml is put
// back as it was at the end.
//   node scripts/deploys.mjs <run>
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on any failure.
import { answerOf, envelope, PROTOCOL } from "./envelope.mjs"
import { need } from "./env.mjs"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { createHash } from "node:crypto"
import { readFileSync, renameSync, writeFileSync } from "node:fs"
import { Effect, Exit, Layer, Schema } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Http, Idempotency, Invocation, ShemProvider } from "shem"
import { items, methodOf } from "./oplog-items.mjs"
import { componentsFor, shemTypes } from "../update-agents.mjs"
import { treeCopy } from "./tree-copy.mjs"
import { runSaid, sayWhileQuiet } from "./said-progress.mjs"

// (said every 30 s it prints nothing else, said-progress.mjs)
sayWhileQuiet("deploys")

const run = process.argv[2] ?? String(Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
// (the local server's well-known admin token, public, as the other scripts have it)
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const { Counter, CounterLess, Holder, F1, F2, describe } = await import("../src/deploys-app.ts")
// (DG13's call in flight when the gate shuts: a function that sleeps, its worker Suspended meanwhile)
// (src/app.ts's `fnsleep`, as it is defined there: app.ts itself imports the generated ./app-build.js, which a plain
// import of it from here does not find)
const FnSleep = Fn.define("fnsleep", { argument: { run: Schema.String, millis: Schema.Number, step: Schema.Number }, result: Schema.Number })
// (every revision built and deployed from a copy of the package made now, scripts/tree-copy.mjs, and only the copy
// written: a write to the tree under test voids the run, ticket 32's R10)
const dir = treeCopy()
const versionFile = `${dir}src/deploys-version.ts`
const yamlFile = `${dir}golem.yaml`
const yaml = readFileSync(yamlFile, "utf8")
/** golem.yaml written whole at once (a new file renamed over it), as deploy-check writes it. */
const writeYaml = (text) => { writeFileSync(`${yamlFile}.${process.pid}.tmp`, text); renameSync(`${yamlFile}.${process.pid}.tmp`, yamlFile) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const rest = async (path, init = {}) => {
  const r = await fetch(`${api}/v1/${path}`, { ...init, headers: { authorization: `Bearer ${token}`, ...(init.body ? { "content-type": "application/json" } : {}) }, signal: AbortSignal.timeout(30_000) })
  const text = await r.text()
  if (!r.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${r.status} ${text.slice(0, 300)}`)
  return text === "" ? undefined : JSON.parse(text)
}
const versionText = (v) => `// The version of ticket 13's actors (\`deploys-app.ts\`) this component hosts: "v1", except while scripts/deploys.mjs
// deploys the others in turn (it writes this file, builds and deploys, and puts "v1" back when it ends).
import type { Version } from "./deploys-app.js"
export const DEPLOYS_VERSION: Version = ${JSON.stringify(v)}
`
let failed = false
/** The skew build's edit (scripts/old-revision/apply-skew.sh's, decision 566: this Shem at the previous protocol, test
 *  only), made in the copy's source and its built provider, or undone. */
const SKEW = [[`${dir}src/wire-bodies.ts`, "export const TEST_ONLY_PROTOCOL_SKEW: number = 0", "export const TEST_ONLY_PROTOCOL_SKEW: number = 1"],
  [`${dir}dist/wire-bodies.js`, "export const TEST_ONLY_PROTOCOL_SKEW = 0;", "export const TEST_ONLY_PROTOCOL_SKEW = 1;"]]
const skewed = (on) => {
  for (const [file, off, onText] of SKEW) {
    const text = readFileSync(file, "utf8"), [from, to] = on ? [off, onText] : [onText, off]
    if (text.split(from).length !== 2) throw new Error(`${file} does not hold ${JSON.stringify(from)} once (update deploys.mjs's SKEW)`)
    writeFileSync(file, text.replace(from, to))
  }
}
/** Deploys version `v` (its cards made and written into golem.yaml first; `flags`, more of deploy.mjs's; `env`, more of
 *  its environment; `skew`, the skew build of it, at the previous protocol; `force`, built afresh), and returns what its deploy said of step 5,
 *  when it began and how long it took. */
const deploy = async (v, flags = [], env = {}, skew = false, force = skew) => {
  if (skew) skewed(true)
  try { return await deployed(v, flags, env, force) } finally { if (skew) skewed(false) }
}
/** (`force`: built whatever golem build's own record of its sources says, as the skew build is, test.sh's
 *  earlier_deploy: the skew's edit, and its undoing, are of a file that build need not watch) */
const deployed = async (v, flags, env, force) => {
  writeFileSync(versionFile, versionText(v))
  const t = Date.now()
  const cards = spawnSync("npm", ["run", "cards", "--silent"], { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  if (cards.status !== 0 || !cards.stdout.startsWith("agents:")) throw new Error(`${v}: npm run cards exited ${cards.status}: ${(cards.stderr || cards.stdout).slice(-600)}`)
  writeYaml(yaml.slice(0, yaml.indexOf("\nagents:\n") + 1) + cards.stdout)
  const said = []
  for (const [cmd, args] of [["golem", ["build", ...(force ? ["--force-build"] : []), "--skip-check", "-Y"]], ["node", ["scripts/deploy.mjs", "-L", ...flags]]]) {
    // (said every 30 s while it runs, said-progress.mjs)
    const r = await runSaid("deploys", `${v}: ${cmd === "node" ? "the deploy" : "the build"}`, cmd, args, { cwd: dir, env: { ...process.env, ...env } })
    if (r.status !== 0) throw new Error(`${v}: ${cmd} ${args.join(" ")} exited ${r.status}: ${(r.stderr || r.stdout).slice(-600)}`)
    if (cmd === "node") for (const l of `${r.stdout}\n${r.stderr}`.split("\n")) if (/update-agents|Shem agents below|agent updates skipped|deploy gate|the gate shut|drained in|still in flight|drain bound/.test(l)) { said.push(l); console.log(`# ${l}`) }
  }
  console.log(`# ${v} deployed in ${Date.now() - t} ms`)
  return { said, at: t, ms: Date.now() - t }
}
// ---- Golem's own view of an agent, through its REST API (never `golem agent list`)
/** The environment's components in its current deployment: each `{ name, id, revision }`. */
const components = async () => {
  const out = spawnSync("golem", ["component", "list", "-L", "--format", "json"], { cwd: dir, encoding: "utf8" }).stdout
  const env = JSON.parse(out.slice(out.indexOf("{"))).components?.[0]?.environmentId
  const d = (await rest(`envs/${env}`)).currentDeployment.deploymentRevision
  return (await rest(`envs/${env}/deployments/${d}/components`)).values.map((c) => ({ name: c.componentName, id: c.id, revision: Number(c.revision) }))
}
/** The main component: its id and current revision. */
const mainComponent = async () => {
  const c = (await components()).find((x) => x.name === "shemgolem:effect-main")
  return { id: c.id, revision: c.revision }
}
const agentName = (type, key) => `${type}(${JSON.stringify(`arg:${JSON.stringify(key)}`)})`
const dplName = (k) => agentName("ShemDpl", id(k))
const meta = async (component, name) => { try { return await rest(`components/${component}/workers/${encodeURIComponent(name)}`) } catch (e) { if (/: 404 /.test(e.message)) return undefined; throw e } }
const oplog = async (component, name) => {
  const all = []
  for (let from = 1; ;) {
    const j = await rest(`components/${component}/workers/${encodeURIComponent(name)}/oplog?count=200&from=${from}`)
    all.push(...items(j.entries))
    if (!j.next || (j.entries ?? []).length === 0) return all
    from = j.next.nextOplogIndex
  }
}
const agents = async (component) => {
  const all = []
  for (let cursor; ;) {
    const page = await rest(`components/${component}/workers/find`, { method: "POST", body: JSON.stringify({ count: 500, precise: true, ...(cursor ? { cursor } : {}) }) })
    all.push(...(page?.workers ?? []))
    cursor = page?.cursor
    if (!cursor) return all
  }
}
/** An agent's oplog since `since`: its update asked for, then applied, with no invocation begun between them (Golem
 *  applies a queued update before the agent's next invocation); the entries' types in order, for the report. */
const updatedBeforeInvoked = (entries, since) => {
  const after = entries.filter((e) => Date.parse(e.entry.timestamp) >= since)
  const types = after.map((e) => e.entry.type === "PendingAgentInvocation" ? `Pending(${e.entry.invocation?.type})` : e.entry.type)
  const asked = types.findIndex((t) => t === "PendingUpdate" || t === "Pending(ManualUpdate)")
  const applied = types.findIndex((t, i) => i > asked && t === "SuccessfulUpdate")
  const failedAt = types.findIndex((t) => t === "FailedUpdate")
  if (asked < 0) throw new Error(`no update asked for since the deploy began: ${types.join(" ")}`)
  if (failedAt >= 0) throw new Error(`its update failed: ${types.join(" ")}`)
  if (applied < 0) throw new Error(`its update not applied: ${types.join(" ")}`)
  const between = types.slice(asked + 1, applied).filter((t) => t === "AgentInvocationStarted")
  if (between.length > 0) throw new Error(`an invocation began before its queued update was applied: ${types.join(" ")}`)
  return { types, invokedAfter: types.slice(applied + 1).includes("AgentInvocationStarted") }
}
/** Where a call kept for later ran, by its agent's own oplog, not the clock (decision 509: a timer that fires before
 *  the deploy's move reaches its agent runs the old code, one after it the new): `started`, the index of the first
 *  invocation begun since `since` that `match` names (an actor's wake-up, `~tick`; a timed worker's `run`), and
 *  `updated`, its `SuccessfulUpdate`'s since then (-1: none); `starts`, how many such invocations began. */
const whereRan = (entries, since, match) => {
  const after = entries.filter((e) => Date.parse(e.entry.timestamp) >= since)
  const isStart = (e) => e.entry.type === "AgentInvocationStarted" && match(JSON.stringify(e.entry))
  const started = after.findIndex(isStart)
  const updated = after.findIndex((e) => e.entry.type === "SuccessfulUpdate")
  return { started, updated, starts: after.filter(isStart).length, onNew: started >= 0 && updated >= 0 && updated < started, types: after.map((e) => e.entry.type) }
}
/** `f`'s value once it is `want`, polled each second, or its last value after `ms`. */
/** A Shem agent's method answered through the CLI (`args`: its parameters, an envelope's for an enveloped one, whose
 *  answer `answerOf` reads), its string result parsed as JSON. */
const invokeJson = (agent, method, args = []) => {
  const r = spawnSync("golem", ["agent", "invoke", "-L", "--format", "json", agent, method, ...args], { cwd: dir, encoding: "utf8", timeout: 60_000 })
  const line = (r.stdout ?? "").split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  if (r.status !== 0 || line === undefined) throw new Error(`${agent} ${method}: golem exited ${r.status}: ${(r.stderr || r.stdout || "").slice(-300)}`)
  return JSON.parse(answerOf(JSON.parse(line).resultJson.value))
}
/** The function calls the main component keeps for later (decision 599): each of its 16 timer agents'
 *  (`ShemFunction("timers-<i>")`) pending map, read by its `timedLook`: `{ agent, handle, name }`. */
const timedPending = () => Array.from({ length: 16 }, (_, i) => `ShemFunction("timers-${i}")`).flatMap((agent) =>
  Object.entries(invokeJson(agent, "timedLook", envelope({}))).map(([handle, e]) => ({ agent, handle, name: JSON.parse(e.wire).name })))
/** The main component's held worker slots (decision 598): each claim agent's (`ShemInbox("wpool-3-<j>")`, 8 for the
 *  default 64 workers) slots by its `workers`, with their worker's id. */
const heldSlots = () => Array.from({ length: 8 }, (_, j) => j).flatMap((j) =>
  Object.entries(invokeJson(`ShemInbox("wpool-3-${j}")`, "workers").workers).flatMap(([i, w]) => w.call === undefined ? [] : [{ worker: `ShemFunction("w-3-${j}-${i}")`, call: w.call }]))
/** The pooled workers whose oplog has a `run` begun since `since` that names `handle` (a call's): each with its oplog. */
const poolRuns = async (component, handle, since) => {
  const found = []
  for (const a of await agents(component)) {
    const name = a.agentId.agentId
    if (!name.startsWith('ShemFunction("w-3-')) continue
    const entries = await oplog(component, name)
    const w = whereRan(entries, since, (x) => x.includes(handle))
    if (w.starts > 0) found.push({ name, entries, w })
  }
  return found
}
/** Whether the invocation `whereRan` found begun (`w.started`, since `since`) finished. */
const finishedAfter = (entries, since, w) => entries.filter((e) => Date.parse(e.entry.timestamp) >= since).slice(w.started + 1).some((e) => e.entry.type === "AgentInvocationFinished")
/** A failure's diagnostic (ticket 32, the wakers left Suspended across deploys in deploys-1 of 2026-12-22): an agent's
 *  metadata (status, revision, pending updates, invocations pending) and its last `n` oplog entries, each with its
 *  time and what it names, printed as `# ` lines. */
const diagnose = async (componentId, name, n = 25) => {
  const m = await meta(componentId, name).catch((e) => ({ error: String(e?.message ?? e).slice(0, 200) }))
  console.log(`# diagnose ${name}: ${JSON.stringify({ status: m?.status, componentRevision: m?.componentRevision, pendingInvocationCount: m?.pendingInvocationCount, updates: m?.updates, lastError: m?.lastError, error: m?.error }).slice(0, 1500)}`)
  const es = await oplog(componentId, name).catch(() => [])
  for (const e of es.slice(-n)) {
    const x = e.entry
    console.log(`# diagnose ${name}: ${x.timestamp} ${x.type}${x.functionName ? ` ${x.functionName}` : ""}${x.invocation?.type ? ` ${x.invocation.type}` : ""} ${JSON.stringify(x).replace(/\s+/g, " ").slice(0, 300)}`)
  }
  // (a waker's: the wake it sleeps in and each queued behind it, by their `at`, read from their inputs, `wakesOf`)
  if (name.startsWith("ShemWaker(")) {
    const w = wakesOf(es)
    console.log(`# diagnose ${name}: asleep in a wake ${w.sleeping === undefined ? "(none begun and unfinished)" : `due ${shownAt(w.sleeping.at)}, begun ${w.sleeping.timestamp}`}; queued wakes: ${w.queued.map((q) => `due ${shownAt(q.at)} (queued ${q.timestamp})`).join(", ") || "none"}`)
  }
}
/** A waker asleep past now (ticket 32, decision 675), read, never inferred: its oplog's unfinished wake has a readable
 *  `at` later than now, and its metadata a PendingUpdate to `revision`. Its `wakesOf` read, or undefined when it is not
 *  asleep so (an agent of another type, too). DG13's named check and DG17's behind check share it. */
const asleepPast = async (componentId, name, revision) => {
  if (!name.startsWith("ShemWaker(")) return undefined
  const w = wakesOf(await oplog(componentId, name)), m = await meta(componentId, name)
  const pending = (m?.updates ?? []).some((u) => u.type === "PendingUpdate" && Number(u.targetRevision) === Number(revision))
  return w.sleeping?.at !== undefined && w.sleeping.at > Date.now() && pending ? w : undefined
}
/** Each object in an oplog entry's value, at any depth, a JSON string's parsed too. */
const objectsIn = (v, out = []) => {
  if (typeof v === "string") { if (/^[{[]/.test(v)) try { objectsIn(JSON.parse(v), out) } catch {} }
  else if (v && typeof v === "object") { out.push(v); for (const x of Object.values(v)) objectsIn(x, out) }
  return out
}
/** A waker's invocation's due time, read from its input (`wake`'s `{ actor, key, at }`, `expireAt`'s `{ at, handle,
 *  holder }`, in their envelope's body): undefined when it cannot be read. */
const wakeAtOf = (entry) => objectsIn(entry?.invocation).find((o) => typeof o.at === "number" && (typeof o.actor === "string" || typeof o.handle === "string"))?.at
const shownAt = (at) => at === undefined ? "unreadable" : `${new Date(at).toISOString()} (${Math.round((at - Date.now()) / 1000)} s from now)`
/** A waker's oplog read for DG13's asleep agents (ticket 32): `sleeping`, its invocation begun and not finished (its
 *  `at`, undefined if unreadable, and its start), and `queued`, each method invocation pending since it began, by its
 *  `at` (undefined if unreadable): a wake-up queued behind the sleep; and `finished`, each wake that finished before
 *  it began, `{ at, started, ended }`. */
const wakesOf = (es) => {
  let begun
  // (and the `at` of each wake that finished: a queued wake of the same `at` is the second of its pair, below)
  const finished = []
  es.forEach((e, i) => {
    const x = e.entry
    if (x?.type === "AgentInvocationStarted" && x.invocation?.type === "AgentMethodInvocation") begun = i
    else if (x?.type === "AgentInvocationFinished") { if (begun !== undefined) finished.push({ at: wakeAtOf(es[begun].entry), started: es[begun].entry.timestamp, ended: x.timestamp }); begun = undefined }
  })
  if (begun === undefined) return { sleeping: undefined, queued: [], finished }
  const queued = es.slice(begun + 1).filter((e) => e.entry?.type === "PendingAgentInvocation" && e.entry.invocation?.type === "AgentMethodInvocation")
    .map((e) => ({ at: wakeAtOf(e.entry), timestamp: e.entry.timestamp }))
  return { sleeping: { at: wakeAtOf(es[begun].entry), timestamp: es[begun].entry.timestamp }, queued, finished }
}
const once = async (f, want, ms) => { let v; for (const t = Date.now(); Date.now() - t < ms; await sleep(1000)) { v = await f(); if (v === want) return v } return v }
const interrupt = (component, name) => rest(`components/${component}/workers/${encodeURIComponent(name)}/interrupt?recovery-immediately=false`, { method: "POST" })
const BULK = 40
/** DG13's bound on one call made during a deploy's move: a router's first call on a new revision waits for its load
 *  (20.2 s once on the main server, deploy.mjs); none answered within it is taken as waiting on. */
const CALL13_BOUND = 60_000
/** How long past its time DG13 leaves the actor whose timer it kept before reading its oplog: its old waker's wake-up,
 *  refused, then the wake-up its recovery arms, each within Golem's scheduler's lateness (about 2 s) and a waker's
 *  start. */
const TIMER13_LATE = 20_000
/** Decision 670's gate as a caller sees it: the router asked every 250 ms, for a path no actor has (404 while the gate
 *  is open; 503 Deploying, with its Retry-After, while it is shut), until `stop`, and past it until the router answers
 *  other than 503 Deploying, within `LIFT_SEEN`: each answer, when asked. (The deploy returns as it writes the gate
 *  lifted, and a router reads the change within the secret's reach, measured at most 400 ms: a probe stopped at once
 *  saw no answer after the gate in the waker-ignores-gate run of 2026-12-21, its last one asked before the lift
 *  reached the router.) */
const LIFT_SEEN = 10_000
const gateProbe = () => {
  let on = true, stopAt
  const seen = []
  const lifted = () => seen.some((x) => x.at >= stopAt && !(x.status === 503 && x.text.includes("Deploying")))
  const done = (async () => {
    while (on || (!lifted() && Date.now() - stopAt < LIFT_SEEN)) {
      const at = Date.now()
      try {
        const r = await fetch(`${base}/dg13-gate-probe`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(30_000) })
        seen.push({ at, status: r.status, retryAfter: r.headers.get("retry-after"), text: (await r.text()).slice(0, 300) })
      } catch (e) { seen.push({ at, status: 0, text: String(e?.message ?? e).slice(0, 200) }) }
      await sleep(250)
    }
  })()
  return { seen, stop: async () => { stopAt = Date.now(); on = false; await done; return seen } }
}
/** The gate's window as the probe saw it: its first and last 503 Deploying, how many, and each Retry-After given. */
const gateWindow = (seen) => {
  const shut = seen.filter((x) => x.status === 503 && x.text.includes("Deploying"))
  return shut.length === 0 ? undefined : { from: shut[0].at, to: shut.at(-1).at, n: shut.length, retryAfters: [...new Set(shut.map((x) => x.retryAfter))], after: seen.filter((x) => x.at > shut.at(-1).at).map((x) => x.status) }
}
/** How long DG13's call in flight sleeps past the gate's expected start, and when its timer due during the gate is:
 *  the gate lasts at least that call, the drain waiting for it. */
const SLEEP13 = 45_000, DUE13_IN_GATE = 15_000
const go = (program, actors = [Counter, Holder], functions = []) =>
  Effect.runPromise(Effect.provide(program, ShemProvider.remote({ actors, functions }).pipe(Layer.provideMerge(Http.provider(base)))))
const within = (e, s = 60) => Effect.timeoutOrElse(e, { duration: `${s} seconds`, orElse: () => Effect.die(new Error(`no answer in ${s} s`)) })
const attached = (d, receipt) => Effect.gen(function* () {
  const call = yield* Invocation.attach(d)(receipt)
  const elements = []
  const exit = yield* Effect.exit(Effect.isEffect(call) ? call : Ch.runForEach(call, (e) => Effect.sync(() => { elements.push(e) })))
  return { elements, end: describe(exit) }
})
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").slice(0, 8).join(" ")}`) }
}
const id = (k) => ({ id: `${k}-${run}` })

const DG12 = "DG12 an actor refuses a helper's wake-up of another Shem protocol, and says so; one of its own protocol it takes"
/** DG12: an old helper's wake-up (decision 409's extension 9, `PROTOCOL` in src/shem-golem.ts, read from there: an
 *  earlier protocol, none, and its own). */
const dg12 = async () => {
  const P = PROTOCOL
  await go(Actor.client(Counter)(id("t")).add({ by: 1 }))
  const since = Date.now()
  // (a waker's wake-up as a helper of another Shem sends it, then one of this Shem's, straight to the actor's agent)
  for (const p of [P - 1, undefined, P]) {
    const wire = JSON.stringify({ t: "~tick", at: Date.now(), ...(p === undefined ? {} : { p }) })
    const r = spawnSync("golem", ["agent", "invoke", "-L", dplName("t"), "deliver", ...envelope({ wire })], { cwd: dir, encoding: "utf8" })
    if (r.status !== 0) throw new Error(`golem agent invoke deliver exited ${r.status}: ${(r.stderr || r.stdout).slice(-400)}`)
  }
  const logs = (await oplog(before.id, dplName("t"))).filter((e) => Date.parse(e.entry.timestamp) >= since && e.entry.type === "Log").map((e) => JSON.stringify(e.entry))
  const said = (what) => logs.filter((l) => l.includes(`refused a ~tick from a helper of Shem's Golem protocol ${what}, not ${P}`) && l.includes("nothing of it is acted on")).length
  assert.equal(said(String(P - 1)), 1, `the wake-up of protocol ${P - 1} not refused and said: ${logs.join(" | ").slice(0, 600)}`)
  assert.equal(said("before 1"), 1, "the wake-up of no protocol (a Shem before it) not refused and said")
  assert.equal(logs.filter((l) => l.includes("refused a")).length, 2, "its own protocol's wake-up refused too")
  assert.equal(await go(within(Actor.client(Counter)(id("t")).get())), 1, "the actor goes on")
}
/** DG13 (decision 669): a deploy across a change of Shem's protocol, its work and its calls (below). */
const dg13 = async () => {
  // ---- DG13 (decision 669): a deploy across a change of Shem's protocol. The skew build of `compatible` (this Shem at
  // the previous protocol, test only) is deployed and moved to, and work is left at that protocol: a timer kept by an
  // actor, due after the next deploy's move (so its waker sleeps through it), and a receipt kept for a retention that
  // ends after it. Then `compatible` at this protocol, with calls made all through its deploy. Its times are read from
  // the skew deploy's own length (twice it, and a minute), not assumed.
  // (decision 670: the work in flight before it drained first; v1's function call that never ends (DG7) interrupted, as
  // an operator would, or no deploy across the protocol drains)
  for (const s of heldSlots()) { console.log(`# DG13: interrupting ${s.worker}, in its call ${s.call.handle ?? ""}, which never ends`); await interrupt(before.id, s.worker).catch((e) => console.log(`# DG13: ${s.worker} not interrupted: ${String(e?.message ?? e).slice(0, 200)}`)) }
  const probeSkew = gateProbe()
  let skew13
  try { skew13 = await deploy("compatible", [], {}, true) } finally { await probeSkew.stop() }
  const skewGate = gateWindow(probeSkew.seen)
  // (the gate's start, from the deploy's own start, as the skew deploy's showed it: the next deploy's is placed by it)
  const g13 = skewGate === undefined ? 0 : skewGate.from - skew13.at
  console.log(`# DG13: the skew deploy's gate: ${skewGate === undefined ? "not seen" : `${skewGate.n} answers 503 Deploying, from ${g13} ms into the deploy for ${skewGate.to - skewGate.from} ms`}`)
  // (before DG13's own times and its count of new wakers, so neither moves: Q13: a submitted call, its record kept the default retention, 24 h, after its end: its actor's first waker sleeps
  // that long; then a timer due soon, which the next waker takes, never the sleeping one: the last DG13 check)
  const Q13 = Actor.client(Counter)(id("dg13q"))
  // (its first waker's name: an actor's waker keyed by its actor, its agent's key and its index, src/shem-golem.ts's `wake`)
  const q13Waker = `ShemWaker(${JSON.stringify(createHash("sha256").update(JSON.stringify(["dpl", `arg:${JSON.stringify(id("dg13q"))}`, 0])).digest("hex"))})`
  await go(Effect.gen(function* () { yield* within(Q13.add({ by: 1 })); yield* Q13.add.submit({ by: 1 }) }))
  await sleep(3000)
  await go(Q13.add.triggerAt(new Date(Date.now() + 5_000), { by: 1 }))
  const lead13 = 2 * skew13.ms + 60_000 + g13 + SLEEP13
  const T13 = Actor.client(Counter)(id("dg13t")), R13 = Actor.client(Counter)(id("dg13r")), G13 = Actor.client(Counter)(id("dg13g"))
  const wakersBefore = new Set((await agents(before.id)).map((a) => a.agentId.agentId).filter((n) => n.startsWith("ShemWaker(")))
  const due13 = Date.now() + lead13
  const kept13 = Date.now() + lead13
  const fixture13 = await go(Effect.gen(function* () {
    const g0 = yield* within(T13.add({ by: 1 }))
    yield* T13.add.triggerAt(new Date(due13), { by: 1 })
    yield* within(R13.add({ by: 1 }))
    const receipt = yield* Invocation.withRetention(R13.add.submit({ by: 1 }), `${Math.ceil(lead13 / 1000)} seconds`)
    const gg = yield* within(G13.add({ by: 1 }))
    return { g0, receipt, gg }
  }))
  // (a timer due while the next deploy's gate is shut, DUE13_IN_GATE past its expected start; and a call in flight when
  // it shuts, which sleeps until SLEEP13 past it, made just before the deploy)
  const dueGate13 = Date.now() + g13 + DUE13_IN_GATE
  await go(G13.add.triggerAt(new Date(dueGate13), { by: 1 }))
  const sleepRun13 = `dg13-${run}`
  const inFlight13 = go(Effect.exit(within(Fn.client(FnSleep)({ run: sleepRun13, millis: g13 + SLEEP13, step: 0 }), (g13 + SLEEP13 + CALL13_BOUND) / 1000)), [], [FnSleep])
    .then((exit) => ({ at: Date.now(), end: describe(exit) }), (e) => ({ at: Date.now(), end: `threw ${String(e?.message ?? e).slice(0, 200)}` }))
  await sleep(2000)
  const wakers13 = (await agents(before.id)).map((a) => a.agentId.agentId).filter((n) => n.startsWith("ShemWaker(") && !wakersBefore.has(n))
  console.log(`# DG13: the skew build deployed in ${skew13.ms} ms; the timer due, and the receipt kept, ${lead13} ms on; its new wakers: ${wakers13.join(", ") || "none"}`)
  // (calls all through the deploy, one after another, each bounded: success, or a typed refusal, never a hang)
  let moving13 = true
  const during13 = []
  const calls13 = (async () => {
    const C = Actor.client(Counter)(id("dg13c"))
    while (moving13) {
      const t = Date.now()
      const exit = await go(Effect.exit(within(C.add({ by: 1 }), CALL13_BOUND / 1000))).catch((e) => ({ threw: e }))
      during13.push({ at: t, ms: Date.now() - t, end: "threw" in exit ? `threw ${String(exit.threw?.message ?? exit.threw).slice(0, 200)}` : describe(exit) })
      await sleep(250)
    }
  })()
  let moved13
  const probe13 = gateProbe()
  try { moved13 = await deploy("compatible", [], {}, false, true) } finally { moving13 = false; await calls13; await probe13.stop() }
  const after13 = Date.now()
  const gate13 = gateWindow(probe13.seen), sleeper13 = await inFlight13
  console.log(`# DG13: the gate: ${gate13 === undefined ? "not seen" : `${gate13.n} answers 503 Deploying over ${gate13.to - gate13.from} ms, Retry-After ${gate13.retryAfters.join(", ")}`}; the call in flight ended at ${sleeper13.at - (gate13?.from ?? 0)} ms into it: ${sleeper13.end}`)
  const line13 = moved13.said.find((l) => /shemgolem:effect-main: \d+ Shem agents below/.test(l)) ?? ""
  // (the agents the move named mid-invocation, behind when it ended: each on the revision once its invocation has
  // ended, the last DG13 check)
  const named13 = []
  await check("DG13 after a deploy across a change of Shem's protocol, no Shem agent of any type is behind but those the move named mid-invocation", async () => {
    const behind = []
    for (const c of await components()) {
      const [meta13] = await componentsFor(rest, [c.id])
      // (Shem's own durable agents, the move's: the app's own, the call in flight's `TriggerLog`, are not Shem's to move)
      const shem = shemTypes(meta13.types)
      const durable = new Set(meta13.types.filter((t) => String(t.mode ?? "durable").toLowerCase() !== "ephemeral" && shem.has(t.type_name)).map((t) => t.type_name))
      for (const a of await agents(c.id)) {
        const n = a.agentId.agentId, type = n.slice(0, n.indexOf("("))
        if (!durable.has(type) || Number(a.componentRevision) >= c.revision) continue
        const named = line13.includes(n) && (a.status === "Running" || a.status === "Suspended")
        if (!named) behind.push(`${n} of ${c.name} (${a.status}, revision ${a.componentRevision} of ${c.revision})`)
        else named13.push({ component: c, name: n })
      }
    }
    assert.deepEqual(behind, [], `left behind: ${line13.slice(0, 400)}`)
  })
  await check("DG13 the deploy across the protocol shut the gate, drained the work in flight, moved every agent, and lifted it (decision 670)", () => {
    const said = moved13.said.join(" | ")
    assert.ok(/the gate shut, new work refused 503 Deploying/.test(said), `the gate not said shut: ${said.slice(0, 600)}`)
    assert.ok(/drained in \d+ ms: nothing in flight at two looks \d+ ms apart/.test(said), `not drained: ${said.slice(0, 600)}`)
    assert.ok(/the deploy gate lifted: the move to Shem protocol \d+ finished/.test(said), `not lifted moved: ${said.slice(0, 600)}`)
  })
  await check("DG13 a call in flight when the gate shut answers (the drain waits for it), and calls while it is shut are refused 503 Deploying with a Retry-After, the router answering again once it lifts", () => {
    assert.ok(gate13 !== undefined, `the router never answered 503 Deploying during the deploy: ${JSON.stringify(probe13.seen.slice(-5))}`)
    assert.ok(sleeper13.at > gate13.from, `the call in flight ended before the gate shut (${sleeper13.at - gate13.from} ms): its premise does not hold`)
    assert.match(sleeper13.end, /^ok /, "the call in flight when the gate shut")
    assert.deepEqual(gate13.retryAfters, ["30"], "each 503 Deploying's Retry-After")
    assert.ok(gate13.after.length > 0 && gate13.after.every((x) => x === 404), `after the gate the router answers as before (404 for no actor): ${gate13.after.join(", ")}`)
  })
  await check("DG13 a timer due while the gate was shut fires once, after it lifts, not during it", async () => {
    assert.ok(gate13 !== undefined && gate13.from < dueGate13 && dueGate13 < gate13.to - 5_000, `the timer was not due inside the gate (due ${dueGate13 - (gate13?.from ?? 0)} ms into it, which lasted ${gate13 === undefined ? "-" : gate13.to - gate13.from} ms): its premise does not hold`)
    // (its wake-up, a deliver of a ~tick: none begun between its time and the gate's end, the probe's last 503 Deploying,
    // within the probe's resolution and the secret's reach, 2 s)
    const ticks = (await oplog(before.id, dplName("dg13g"))).filter((e) => e.entry.type === "AgentInvocationStarted" && JSON.stringify(e.entry).includes("~tick")).map((e) => Date.parse(e.entry.timestamp))
    const during = ticks.filter((t) => t >= dueGate13 && t < gate13.to - 2_000)
    assert.deepEqual(during.map((t) => `${t - gate13.from} ms into the gate`), [], "a wake-up while the gate was shut")
    // (after the gate, its waker, held in `whileGated`, sees it open within GATE_RECHECK and sends its wake-up on the old
    // protocol; the moved actor refuses it and arms its timer again from its state (`ON_REFUSED`), and the wake-up that
    // arms fires it, as DG13's kept timer's does after its time: so the actor is left alone for TIMER13_LATE past the
    // gate's end, as that one is past its time (run 8, 2026-12-21: read at once, before the recovery, one add short).
    // A call of it is a turn, which arms its timers again from its state, so it is read only then)
    await sleep(Math.max(0, gate13.to + TIMER13_LATE - Date.now()))
    const after = (await oplog(before.id, dplName("dg13g"))).filter((e) => Date.parse(e.entry.timestamp) >= gate13.from)
    const said = after.map((e) => `${e.entry.type}@${e.entry.timestamp.slice(11, 23)}${e.entry.type === "AgentInvocationStarted" && JSON.stringify(e.entry).includes("~tick") ? "(~tick)" : ""}`).filter((t) => !/^(Start|End|GrowMemory|SpanClosed)@/.test(t)).join(" ")
    assert.equal(await go(within(G13.get())), 2 * fixture13.gg, `the timer's add, ${TIMER13_LATE} ms after the gate, the actor left alone till then (gate ${new Date(gate13.from).toISOString().slice(11, 23)} to ${new Date(gate13.to).toISOString().slice(11, 23)}): ${said.slice(0, 1500)}`)
    await sleep(3_000)
    assert.equal(await go(within(G13.get())), 2 * fixture13.gg, "the timer fired more than once")
  })
  await check("DG13 calls made during the move each succeed or are refused by name, none waits on", () => {
    const kinds = {}
    for (const d of during13) { const k = /^ok /.test(d.end) ? "ok" : d.end.replace(/:.*$/, "").slice(0, 60); kinds[k] = (kinds[k] ?? 0) + 1 }
    console.log(`# DG13: ${during13.length} calls during the deploy: ${JSON.stringify(kinds)}; the longest ${Math.max(0, ...during13.map((d) => d.ms))} ms`)
    assert.ok(during13.length > 0, "no call made during the deploy")
    const wrong = during13.filter((d) => !/^ok /.test(d.end) && !/^unavailable \((not run|ran)\): .*protocol/.test(d.end))
    // (the router's own record of each failure, its cause, said for the trace: its log agent, read from the CLI)
    if (wrong.length > 0) console.log(`# DG13: the routers' log: ${(spawnSync("golem", ["agent", "invoke", "-L", "--format", "json", 'ShemLog("router")', "recentJson"], { cwd: dir, encoding: "utf8", timeout: 60_000 }).stdout ?? "").slice(-6000)}`)
    assert.deepEqual(wrong.map((d) => `${new Date(d.at).toISOString()} in ${d.ms} ms: ${d.end}`), [], "a call neither answered nor refused by name")
  })
  await check("DG13 a record kept across the move is there after it, and past its retention it is gone", () => go(Effect.gen(function* () {
    assert.ok(after13 < kept13, `the move ended past the record's retention (${after13 - kept13} ms): its premise does not hold`)
    assert.match((yield* within(attached(Counter, fixture13.receipt))).end, /^ok /, "the record after the move")
    yield* Effect.sleep(Math.max(0, kept13 - Date.now()) + 5_000)
    const late = yield* Effect.exit(within(Effect.flatMap(Invocation.attach(Counter)(fixture13.receipt), (call) => call)))
    assert.ok(Exit.isFailure(late) && String(late.cause).includes("ReceiptNotFound"), `past its retention, the record answered: ${describe(late)}`)
  })))
  await check("DG13 a timer kept across the move by an actor fires once after it, on the new code; its waker slept through the move", async () => {
    assert.ok(after13 < due13, `the move ended past the timer's time (${after13 - due13} ms): its premise does not hold`)
    assert.ok(wakers13.some((w) => line13.includes(`${w} (Suspended)`)), `no new waker named Suspended by the move (${wakers13.join(", ")}): ${line13.slice(0, 400)}`)
    // (the actor left alone until past its timer's time: a call of it is a turn, which arms its timers again from its
    // state whatever became of its wake-up, so what the refused wake-up's recovery did (`ON_REFUSED`) is read from its
    // oplog, through REST, before any call of it: the old waker's wake-up refused, its premise; then its value)
    await sleep(Math.max(0, due13 - Date.now()) + TIMER13_LATE)
    const after = (await oplog(before.id, dplName("dg13t"))).filter((e) => Date.parse(e.entry.timestamp) >= moved13.at)
    const said = after.map((e) => `${e.entry.type}@${e.entry.timestamp.slice(11, 23)}`).filter((t) => !/^(Start|End|GrowMemory|SpanClosed)@/.test(t)).join(" ")
    const updated = after.findIndex((e) => e.entry.type === "SuccessfulUpdate")
    const refusedAt = after.findIndex((e, i) => i > updated && e.entry.type === "Log" && JSON.stringify(e.entry).includes("was called at protocol"))
    assert.ok(updated >= 0 && refusedAt > updated, `the old waker's wake-up was not refused after the actor's update (due ${new Date(due13).toISOString().slice(11, 23)}): ${said}`)
    // (its add, read by the first call of it since the move: its timer fired, armed again by the refused wake-up's
    // recovery; lost, it is one add short, mutant deliver-no-rearm)
    const want = 2 * fixture13.g0
    assert.equal(await go(within(T13.get())), want, `the timer's add, after its time, the actor left alone till then: ${said}`)
    await sleep(3_000)
    assert.equal(await go(within(T13.get())), want, "the timer fired more than once")
  })
  // (the move's queued updates applied: by now every invocation it named has ended, the held wakers' after the gate
  // lifted and the sleeping one's at its timer's time, so each is looked at, within the move's own bound, until it is on
  // the revision)
  // (ticket 32, the coordinator's ruling of 2026-12-22: a waker still in the wake it sleeps in, whose `at`, read from its
  // input, lies past this check, its update to the revision pending, is asleep, not behind: an actor's first waker takes
  // a submitted call's record's letting go, its retention (24 h here, the default) after the call's end, and sleeps
  // that long, taking its queued update when it wakes. Read, never inferred: an `at` or an update that cannot be read
  // leaves the agent behind)
  const asleep13 = []
  await check("DG13 every agent the move named mid-invocation is on the new revision once its invocation has ended", async () => {
    assert.ok(named13.length > 0, "the move named no agent mid-invocation: its premise does not hold")
    const still = []
    for (const { component, name } of named13) {
      let a
      for (const t = Date.now(); Date.now() - t < 60_000; await sleep(1_000)) {
        a = (await agents(component.id)).find((x) => x.agentId.agentId === name)
        if (a === undefined || Number(a.componentRevision) >= component.revision) break
      }
      if (a === undefined || Number(a.componentRevision) >= component.revision) continue
      const w = await asleepPast(component.id, name, component.revision)
      if (w !== undefined) { asleep13.push({ component, name, ...w }); continue }
      still.push(`${name} (${a.status}, revision ${a.componentRevision} of ${component.revision})`)
    }
    for (const x of asleep13) console.log(`# DG13: ${x.name} asleep in its wake, due ${shownAt(x.sleeping.at)}, its update to revision ${x.component.revision} pending; queued behind it: ${x.queued.map((q) => `due ${shownAt(q.at)}`).join(", ") || "none"}`)
    if (still.length > 0) for (const { component, name } of named13) if (still.some((x) => x.startsWith(name))) await diagnose(component.id, name)
    assert.deepEqual(still, [], `named mid-invocation by the move and still behind 60 s on: ${named13.map((x) => x.name).join(", ")}`)
    console.log(`# DG13: the ${named13.length} agents the move named mid-invocation are on the revision, or asleep (${asleep13.length}): ${named13.map((x) => x.name).join(", ")}`)
  })
  // (and no wake-up is held behind a sleep: a waker takes a wake-up only when its last is due no later than it, so one
  // due sooner goes to another; one queued behind a day's sleep would fire a day late. DG13's fixture Q13 sets a timer
  // after its first waker is asleep in its record's 24 h)
  await check("DG13 a waker asleep past the move holds no wake-up due before its sleep's end", () => {
    assert.ok(asleep13.some((x) => x.name === q13Waker), `Q13's first waker (${q13Waker}) was not found asleep past the move: its premise does not hold (asleep: ${asleep13.map((x) => x.name).join(", ") || "none"})`)
    const early = [], unread = []
    // (a wake-up goes to its waker twice, `wake` in src/shem-golem.ts: triggered at once, and scheduled at its time as
    // the trigger's backup. The waker takes a wake-up only when its last is due no later, so a wake-up due now and then
    // a record's 24 h one, armed in that order, both go to one waker: the trigger of the first runs and fires the timer,
    // the waker then sleeps toward the second, and the first's schedule copy, which Golem's scheduler delivers a second
    // or two later, lands behind that sleep, its trigger having fired already. Harmless: due by then, it finds nothing
    // due and fires nothing. So a queued wake counts as such a copy only when a wake of the identical `at` is read, in
    // the oplog, finished on the same waker before its sleep began, both entries said; one whose trigger did not finish
    // there is a held timer, and fails)
    for (const x of asleep13) for (const q of x.queued) {
      if (q.at === undefined) { unread.push(`${x.name} (queued ${q.timestamp})`); continue }
      if (q.at >= x.sleeping.at) continue
      const twin = x.finished.find((f) => f.at === q.at)
      if (twin !== undefined) console.log(`# DG13: ${x.name}: queued wake due ${shownAt(q.at)} (queued ${q.timestamp}) is the schedule copy of the wake of the same time that finished on it (started ${twin.started}, finished ${twin.ended}) before its sleep, due ${shownAt(x.sleeping.at)}, began (${x.sleeping.timestamp})`)
      else early.push(`${x.name}: due ${shownAt(q.at)}, queued behind its sleep due ${shownAt(x.sleeping.at)}, no wake of that time finished on it before the sleep began`)
    }
    assert.deepEqual(unread, [], "a queued wake-up's due time could not be read")
    assert.deepEqual(early, [], "a wake-up queued behind a waker's sleep, due before the sleep's end")
  })

}
/** `rollback()` to deployment `to`, in a process of its own, each of its lines kept (`lines`, `{ at, l }`); sent
 *  `signal` (SIGSTOP or SIGKILL) as soon as it says its switch is done (`switched()`, when). `ended`: its exit. */
const rollbackChild = (to, signal) => {
  const lines = []
  let switchedAt
  const child = spawn(process.execPath, ["--input-type=module", "-e",
    `import { rollback } from ${JSON.stringify(`${dir}deploy.mjs`)}; const r = await rollback({ args: ["-L"], to: ${to} }); console.log("ROLLBACK-RESULT " + JSON.stringify({ code: r.code, failure: r.failure, moved: r.agents.moved, failed: r.agents.failed })); process.exit(0)`],
    { cwd: dir, env: process.env, stdio: ["ignore", "pipe", "pipe"] })
  const ended = new Promise((done) => child.on("close", (code, sig) => done({ code, signal: sig })))
  const pending = { out: "", err: "" }
  const take = (which) => (d) => {
    const all = (pending[which] + String(d)).split("\n")
    pending[which] = all.pop()
    for (const l of all.filter((x) => x !== "")) {
      lines.push({ at: Date.now(), l })
      if (signal !== undefined && switchedAt === undefined && /^shem-golem rollback: deployment \d+ is current$/.test(l)) { switchedAt = Date.now(); child.kill(signal) }
    }
  }
  child.stdout.on("data", take("out"))
  child.stderr.on("data", take("err"))
  return { child, lines, ended, switched: () => switchedAt, result: () => { const l = lines.find((x) => x.l.startsWith("ROLLBACK-RESULT ")); return l === undefined ? undefined : JSON.parse(l.l.slice("ROLLBACK-RESULT ".length)) } }
}
/** DG15 (decision 674): a rollback across Shem's protocol, through the deploy's gate. The skew build of `compatible`
 *  (the previous protocol) deployed, then `compatible` at this one; a call in flight; then `rollback()` back to the
 *  skew deployment, in a process of its own, which is stopped (SIGSTOP) once it says the switch is done, for longer
 *  than the gate's lease, and then let go on (SIGCONT). Its gate shuts and drains before the switch (the call in
 *  flight answers); from the switch until its move has finished the router refuses 503 Deploying, past the lease's end
 *  too, the rollback's process stopped (fail closed: `moved` one below the target's protocol, decision 674); once the
 *  move has finished the router answers again. Mutants `rollback-skips-drain` and `rollback-lease-only`. */
const DG15 = "DG15 a rollback across Shem's protocol shuts the gate and drains before its switch; from the switch until its move has finished new calls are refused 503 Deploying, past a lapsed lease too; once it has, the router answers again"
/** How long DG15's call in flight sleeps: past the rollback's gate shutting, its drain waiting for it. */
const SLEEP15 = 20_000
const dg15 = async () => {
  const say = (l) => console.log(`# DG15: ${l}`)
  const { GATE_LEASE } = await import(`${dir}deploy.mjs`)
  for (const s of heldSlots()) { say(`interrupting ${s.worker}, in its call ${s.call.handle ?? ""}, which never ends`); await interrupt(before.id, s.worker).catch((e) => say(`${s.worker} not interrupted: ${String(e?.message ?? e).slice(0, 200)}`)) }
  await deploy("compatible", [], {}, true)
  const out = spawnSync("golem", ["component", "list", "-L", "--format", "json"], { cwd: dir, encoding: "utf8" }).stdout
  const env = JSON.parse(out.slice(out.indexOf("{"))).components?.[0]?.environmentId
  const skewRev = (await rest(`envs/${env}`)).currentDeployment.deploymentRevision
  await deploy("compatible", [], {}, false, true)
  const fromRev = (await rest(`envs/${env}`)).currentDeployment.deploymentRevision
  say(`the skew build is deployment ${skewRev}, this protocol's ${fromRev}: rolling back to ${skewRev}`)
  // (decision 677: H15, an actor of this protocol whose timer is due while the rollback's gate is shut: its first waker
  // held in its wake, mid-invocation, through the switch and the move, above the target. DG15K reads what it does)
  const H15 = Actor.client(Counter)(id("dg15h"))
  const h0 = await go(within(H15.add({ by: 1 })))
  const fromRevision = (await mainComponent()).revision
  const dueH15 = Date.now() + DUE15_IN_GATE
  await go(H15.add.triggerAt(new Date(dueH15), { by: 1 }))
  // (the router as a caller sees it, all through the rollback; and a call in flight as it starts)
  const probe = gateProbe()
  const sleeper = go(Effect.exit(within(Fn.client(FnSleep)({ run: `dg15-${run}`, millis: SLEEP15, step: 0 }), (SLEEP15 + CALL13_BOUND) / 1000)), [], [FnSleep])
    .then((exit) => ({ at: Date.now(), end: describe(exit) }), (e) => ({ at: Date.now(), end: `threw ${String(e?.message ?? e).slice(0, 200)}` }))
  await sleep(2000)
  const r = rollbackChild(skewRev, "SIGSTOP")
  const lines = r.lines
  try {
    // (the switch said, the rollback stopped: past its lease's end, at most GATE_LEASE after its last renewal)
    for (const t = Date.now(); r.switched() === undefined && Date.now() - t < 10 * 60_000; await sleep(200)) if (r.child.exitCode !== null) break
    const switchedAt = r.switched()
    if (switchedAt === undefined) throw new Error(`the rollback never said its switch: ${lines.slice(-8).map((x) => x.l).join(" | ")}`)
    say(`switched, the rollback's process stopped; waiting past its gate's lease (${GATE_LEASE} ms)`)
    await sleep(GATE_LEASE + 5_000)
    const lapsed = Date.now()
    await sleep(3_000)
    r.child.kill("SIGCONT")
    const exit = await r.ended
    const resumed = Date.now()
    held15 = { H15, h0, dueH15, fromRevision, resumed, waker: wakerOf("dpl", id("dg15h"), 0), shutAt: undefined, said: lines.map((x) => x.l) }
    const seen = await probe.stop()
    const said = lines.map((x) => x.l)
    for (const l of said.filter((l) => /gate|drain|still in flight|WARNING|ROLLBACK-RESULT|agents-left|is current/.test(l))) say(l)
    const shut = seen.filter((x) => x.status === 503 && x.text.includes("Deploying"))
    held15.shutAt = shut[0]?.at
    assert.ok(exit.code === 0 && r.result() !== undefined, `the rollback's process: ${JSON.stringify(exit)}: ${said.slice(-6).join(" | ")}`)
    assert.ok(shut.some((x) => x.at < switchedAt), `the rollback did not shut the gate before its switch: ${said.filter((l) => /gate|drain/.test(l)).join(" | ").slice(0, 400)}`)
    assert.ok(said.some((l) => /drained in \d+ ms/.test(l)), `the rollback did not drain: ${said.join(" | ").slice(0, 600)}`)
    const sl = await sleeper
    assert.ok(sl.at > shut[0].at, `the call in flight ended before the gate shut (${sl.at - shut[0].at} ms): its premise does not hold`)
    assert.match(sl.end, /^ok /, "the call in flight when the rollback's gate shut")
    // (from the switch until the process was let go on, every answer 503 Deploying: the lease live, then lapsed)
    const between = seen.filter((x) => x.at >= switchedAt && x.at < resumed - 1_000)
    const open = between.filter((x) => !(x.status === 503 && x.text.includes("Deploying")))
    assert.ok(between.some((x) => x.at >= lapsed), "no answer read after the lease lapsed: its premise does not hold")
    assert.deepEqual(open.map((x) => `${x.at >= lapsed ? "after the lease lapsed" : "with the lease live"}, ${x.at - switchedAt} ms after the switch: ${x.status} ${x.text.slice(0, 80)}`), [], "a call admitted between the switch and the end of the move")
    assert.ok(said.some((l) => /the deploy gate lifted: the move to Shem protocol \d+ finished/.test(l)), `the gate not lifted to the target's protocol: ${said.filter((l) => /gate/.test(l)).join(" | ")}`)
    const after = seen.filter((x) => x.at > resumed && !(x.status === 503 && x.text.includes("Deploying")))
    assert.ok(after.length > 0 && after.every((x) => x.status === 404), `once the move had finished the router answers as before (404 for no actor): ${seen.slice(-5).map((x) => x.status).join(", ")}`)
  } finally {
    if (r.child.exitCode === null) { r.child.kill("SIGCONT"); await Promise.race([r.ended, sleep(10 * 60_000)]) }
    await probe.stop()
  }
  skew15 = skewRev
}
/** The skew deployment DG15 made, for DG17 (which deploys its own when DG15 has not run). */
let skew15
/** How long after it is armed DG15's held actor's timer is due: past the rollback's gate shutting (within a few
 *  seconds of its start), before its drain ends (the call in flight, SLEEP15). */
const DUE15_IN_GATE = 10_000
/** How long DG15K waits, past the rollback's end, for the held waker's timer to fire: the waker let go by `kept` at
 *  its next look (`GATE_RECHECK`), the refused wake-up's re-arm, the waker's queued update, then the wake-up. */
const KEPT15_BOUND = 90_000
/** What DG15 left for DG15K: its held actor, its count before its timer, the timer's due time, the revision its waker
 *  was made on, when the rollback ended, the waker's name and the rollback's lines. */
let held15
/** An actor's waker's name, as src/shem-golem.ts's `wake` keys it: by its actor, its agent's key and its index. */
const wakerOf = (actor, make, i) => `ShemWaker(${JSON.stringify(createHash("sha256").update(JSON.stringify([actor, `arg:${JSON.stringify(make)}`, i])).digest("hex"))})`
/** The gate's secret text as the current deployment's main reaper reads it, and who reads it (decision 677). */
const reaperGate = () => {
  const r = spawnSync("golem", ["agent", "invoke", "-L", "--no-stream", "--format", "json", "ShemReaper()", "gate"], { cwd: dir, encoding: "utf8", timeout: 120_000 })
  if (r.status !== 0) throw new Error(`golem agent invoke ShemReaper() gate exited ${r.status}: ${(r.stderr || r.stdout).slice(-300)}`)
  const line = r.stdout.split("\n").filter((l) => l.includes('"agent.invoke"')).pop() ?? ""
  return JSON.parse(answerOf(JSON.parse(line).resultJson?.value))
}
/** DG15K (decision 677): a waker left above the target, mid-invocation, by DG15's rollback. Its actor's timer was due
 *  while the rollback's gate was shut, so the waker is held in its wake through the switch and the move, which asks
 *  its update and queues it. The lift writes `moved` the target's protocol, below the waker's, and `kept` its
 *  revision: let go, it finishes its wake on its own code, then takes its update to the target, and the timer fires
 *  once. The waker says who it was as the gate read it: its own old revision, by its kept list. Then a gate shut by
 *  hand for a few seconds holds the same waker, now moved, which says the target's revision. Mutants `kept-ignored`
 *  (the reader's `kept` not read) and `kept-excludes-queued` (the move's queued agents left out of `kept`): the waker
 *  never let go, its timer never firing, failed by name within KEPT15_BOUND. */
const DG15K = "DG15K a waker left above the target mid-invocation by a rollback finishes its wake on its own code once the gate lifts, then takes its update to the target"
const dg15k = async () => {
  const say = (l) => console.log(`# DG15K: ${l}`)
  assert.ok(held15 !== undefined, "DG15 left no held waker: its premise does not hold")
  const { H15, h0, dueH15, fromRevision, resumed, waker } = held15
  const target = await mainComponent()
  assert.ok(held15.shutAt !== undefined && held15.shutAt < dueH15, `the held actor's timer was not due while the gate was shut (due ${dueH15 - (held15.shutAt ?? 0)} ms after it shut): its premise does not hold`)
  assert.ok(held15.said.some((l) => l.includes(waker)), `the rollback's move did not name the held waker ${waker}: its premise does not hold: ${held15.said.filter((l) => /update-agents|Shem agents/.test(l)).join(" | ").slice(0, 600)}`)
  let n
  for (; Date.now() - resumed < KEPT15_BOUND; await sleep(2_000)) { n = await go(within(H15.get())); if (n === h0 + 1) break }
  if (n !== h0 + 1) await diagnose(target.id, waker)
  assert.equal(n, h0 + 1, `the held waker's timer did not fire within ${KEPT15_BOUND} ms of the rollback's end: ${waker} never let go past the gate (kept)`)
  await sleep(3_000)
  assert.equal(await go(within(H15.get())), h0 + 1, "the held actor's timer fired more than once")
  const es = await oplog(target.id, waker)
  const finished = es.filter((e) => e.entry.type === "AgentInvocationFinished" && methodOf(e) === "wake")
  const lets = es.filter((e) => e.entry.type === "Log" && JSON.stringify(e.entry).includes("held by the deploy gate, let go")).map((e) => JSON.stringify(e.entry))
  say(`${waker}: wakes finished on revisions ${finished.map((e) => e.entry.componentRevision).join(", ")}; let go: ${lets.map((l) => (/let go [^"\\]*/.exec(l) ?? [""])[0]).join(" | ")}`)
  assert.ok(lets.some((l) => l.includes("by its kept list") && l.includes(`as component ${target.id} revision ${fromRevision}`)), `the held waker did not say it was let go by its kept list as its own old revision (${target.id} ${fromRevision}): ${lets.join(" | ").slice(0, 600)}`)
  const startedAt = es.findIndex((e) => e.entry.type === "AgentInvocationStarted" && e.entry.invocation?.type === "AgentMethodInvocation" && wakeAtOf(e.entry) === Math.ceil(dueH15))
  assert.ok(startedAt >= 0, `no wake of the held timer (due ${dueH15}) in ${waker}'s oplog`)
  const ownEnd = es.slice(startedAt).find((e) => e.entry.type === "AgentInvocationFinished")
  assert.equal(Number(ownEnd?.entry.componentRevision), fromRevision, "the held wake did not finish on its own code")
  const m = await meta(target.id, waker)
  assert.ok(Number(m?.componentRevision) === target.revision && (m?.updates ?? []).some((u) => u.type === "SuccessfulUpdate" && Number(u.targetRevision) === target.revision), `the held waker did not take its update to the target (revision ${target.revision}) after its wake: ${JSON.stringify({ revision: m?.componentRevision, updates: m?.updates }).slice(0, 600)}`)
  // (the moved waker as the gate reads it: held by a lease set by hand, a few seconds, the gate's text kept)
  const gate = reaperGate()
  assert.equal(gate.revision, target.revision, `the target's reaper reads revision ${gate.revision}, not the target's ${target.revision}`)
  const setGate = (text) => {
    const r = spawnSync("golem", ["secret", "create", "shemDeploy", "--type", "string", "--value", text, "--update-existing", "-L"], { cwd: dir, encoding: "utf8", timeout: 60_000 })
    if (r.status !== 0) throw new Error(`golem secret create exited ${r.status}: ${(r.stderr || r.stdout).slice(-300)}`)
  }
  const t0 = Date.now()
  await go(H15.add.triggerAt(new Date(t0 + 3_000), { by: 1 }))
  setGate(JSON.stringify({ ...JSON.parse(gate.text), since: t0, renewed: t0, lease: 8_000 }))
  try { await sleep(8_000 + TIMER13_LATE) } finally { setGate(gate.text) }
  assert.equal(await go(within(H15.get())), h0 + 2, "the moved waker's timer, after the gate shut by hand")
  const again = (await oplog(target.id, waker)).filter((e) => e.entry.type === "Log" && JSON.stringify(e.entry).includes("held by the deploy gate, let go")).map((e) => JSON.stringify(e.entry))
  assert.ok(again.some((l) => !l.includes("by its kept list") && l.includes(`as component ${target.id} revision ${target.revision}`)), `the moved waker did not say it was let go as the target's revision (${target.id} ${target.revision}): ${again.join(" | ").slice(0, 600)}`)
}
/** DG17 (decision 674): a rollback whose process dies after its switch, and its rerun. `compatible` deployed (this
 *  protocol), over the skew deployment (DG15's, or its own); `rollback()` to the skew deployment in a process of its
 *  own, killed (SIGKILL) once it says the switch is done. Past the gate's lease the target's routers still refuse 503
 *  Deploying (fail closed: nothing renews the lease, and `moved` stays one below the target's protocol); the rollback
 *  run again, naming the deployment now current, finishes the move: it drains, moves every agent and lifts the gate,
 *  the router answering again. Mutant `rollback-rerun-refused` (the rerun a usage mistake, as before). */
const DG17 = "DG17 a rollback killed after its switch leaves the target's routers refusing 503 Deploying past the gate's lease; run again, naming that deployment, it finishes the move and lifts the gate"
const dg17 = async () => {
  const say = (l) => console.log(`# DG17: ${l}`)
  const { GATE_LEASE } = await import(`${dir}deploy.mjs`)
  const out = spawnSync("golem", ["component", "list", "-L", "--format", "json"], { cwd: dir, encoding: "utf8" }).stdout
  const env = JSON.parse(out.slice(out.indexOf("{"))).components?.[0]?.environmentId
  let skewRev = skew15
  if (skewRev === undefined) { await deploy("compatible", [], {}, true); skewRev = (await rest(`envs/${env}`)).currentDeployment.deploymentRevision }
  await deploy("compatible", [], {}, false, true)
  say(`rolling back to the skew deployment ${skewRev}, the process killed after its switch`)
  const probe = gateProbe()
  let seen
  try {
    const killed = rollbackChild(skewRev, "SIGKILL")
    const exit = await killed.ended
    const switchedAt = killed.switched()
    if (switchedAt === undefined) throw new Error(`the rollback ended without its switch (${JSON.stringify(exit)}): ${killed.lines.slice(-8).map((x) => x.l).join(" | ")}`)
    assert.equal((await rest(`envs/${env}`)).currentDeployment.deploymentRevision, skewRev, "the killed rollback's switch")
    say(`killed after its switch; waiting past its gate's lease (${GATE_LEASE} ms)`)
    await sleep(GATE_LEASE + 5_000)
    const lapsed = Date.now()
    await sleep(3_000)
    const before17 = Date.now()
    const rerun = rollbackChild(skewRev)
    await rerun.ended
    const rerunEnd = Date.now()
    seen = await probe.stop()
    const said = rerun.lines.map((x) => x.l)
    for (const l of said.filter((l) => /gate|drain|still in flight|WARNING|ROLLBACK-RESULT|agents-left|finishing/.test(l))) say(l)
    const between = seen.filter((x) => x.at >= switchedAt && x.at < before17)
    assert.ok(between.some((x) => x.at >= lapsed), "no answer read after the lease lapsed: its premise does not hold")
    const open = between.filter((x) => !(x.status === 503 && x.text.includes("Deploying")))
    assert.deepEqual(open.map((x) => `${x.at >= lapsed ? "after the lease lapsed" : "with the lease live"}, ${x.at - switchedAt} ms after the switch: ${x.status} ${x.text.slice(0, 80)}`), [], "a call admitted after the killed rollback's switch, before its rerun")
    const result = rerun.result()
    assert.ok(result !== undefined && said.some((l) => /its move not finished .*: finishing it/.test(l)), `the rerun did not finish the rollback's move: ${JSON.stringify(result)} ${said.slice(-4).join(" | ").slice(0, 400)}`)
    assert.ok(said.some((l) => /drained in \d+ ms/.test(l)) && said.some((l) => /the deploy gate lifted: the move to Shem protocol \d+ finished/.test(l)), `the rerun did not drain and lift the gate: ${said.filter((l) => /gate|drain/.test(l)).join(" | ")}`)
    // (every Shem agent on the target's revision, but a waker the move named mid-invocation that is asleep past now,
    // read as DG13 reads it, `asleepPast`: the move's own summary line read for the names, and its error lines)
    const moveLine = said.filter((l) => /update-agents|Shem agents (below|off)/.test(l)).join(" ")
    const midNamed = /\d+ mid-invocation/.test(moveLine)
    const behind = [], exempt = []
    for (const c of await components()) {
      const [meta17] = await componentsFor(rest, [c.id])
      const shem = shemTypes(meta17.types)
      const durable = new Set(meta17.types.filter((t) => String(t.mode ?? "durable").toLowerCase() !== "ephemeral" && shem.has(t.type_name)).map((t) => t.type_name))
      for (const a of await agents(c.id)) {
        const n = a.agentId.agentId, type = n.slice(0, n.indexOf("("))
        if (!durable.has(type) || Number(a.componentRevision) === c.revision) continue
        const w = moveLine.includes(n) ? await asleepPast(c.id, n, c.revision) : undefined
        if (w !== undefined) { exempt.push(n); say(`${n} asleep in its wake, due ${shownAt(w.sleeping.at)}, its update to revision ${c.revision} pending`); continue }
        behind.push(`${n} of ${c.name} (${a.status}, revision ${a.componentRevision} of ${c.revision})`)
      }
    }
    // (a filter that never matches passes silently, as this one's did for two runs: when the move's summary names any
    // agent mid-invocation, the exemptions are not empty)
    assert.ok(!midNamed || exempt.length > 0, `the rerun's move named agents mid-invocation, and none was exempt as asleep: ${moveLine.slice(0, 400)}`)
    assert.deepEqual(behind, [], "not on the rolled-back revision after the rerun")
    const after = seen.filter((x) => x.at > rerunEnd && !(x.status === 503 && x.text.includes("Deploying")))
    assert.ok(after.length > 0 && after.every((x) => x.status === 404), `once the rerun had finished the router answers as before (404 for no actor): ${seen.slice(-5).map((x) => x.status).join(", ")}`)
  } finally { if (seen === undefined) await probe.stop() }
}
/** DG14 (decision 670, conditions b and c): the gate as its secret says, set by hand as a deploy would leave it. */
const DG14 = "DG14 a gate's lease set and never renewed stops gating once it ends; code of a protocol past the one the agents were moved to refuses 503 Deploying until the move is recorded"
const dg14 = async () => {
  const setGate = (text) => {
    const r = spawnSync("golem", ["secret", "create", "shemDeploy", "--type", "string", "--value", text, "--update-existing", "-L"], { cwd: dir, encoding: "utf8", timeout: 60_000 })
    if (r.status !== 0) throw new Error(`golem secret create exited ${r.status}: ${(r.stderr || r.stdout).slice(-300)}`)
  }
  const ask = async () => { const r = await fetch(`${base}/dg14-gate-probe`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}", signal: AbortSignal.timeout(30_000) }); return { status: r.status, text: await r.text() } }
  const until = async (want, ms) => { for (const t = Date.now(); Date.now() - t < ms; await sleep(250)) { const a = await ask(); if (want(a)) return a } return ask() }
  try {
    // (b: a lease of 15 s, set at once and never renewed, as a deploy that died leaves it)
    const LEASE = 15_000, set = Date.now()
    setGate(JSON.stringify({ since: set, renewed: set, lease: LEASE }))
    const shut = await until((a) => a.status === 503, 5_000)
    assert.ok(shut.status === 503 && shut.text.includes("Deploying"), `the lease not seen: ${shut.status} ${shut.text.slice(0, 200)}`)
    const ended = await until((a) => a.status !== 503, LEASE + 10_000)
    const at = Date.now() - set
    assert.equal(ended.status, 404, `the lease ended, the router answers as before: ${ended.text.slice(0, 200)}`)
    assert.ok(at >= LEASE - 500, `open ${at} ms after the lease was set, before it ended`)
    for (let i = 0; i < 8; i++) { const a = await ask(); assert.equal(a.status, 404, `open for good after its end: ${a.text.slice(0, 200)}`); await sleep(250) }
    // (c: the agents recorded as moved to the protocol before this code's)
    setGate(JSON.stringify({ moved: PROTOCOL - 1 }))
    const unmoved = await until((a) => a.status === 503, 5_000)
    assert.ok(unmoved.status === 503 && unmoved.text.includes("Deploying") && unmoved.text.includes("its move not done"), `code past the move not refused: ${unmoved.status} ${unmoved.text.slice(0, 300)}`)
    setGate(JSON.stringify({ moved: PROTOCOL }))
    assert.equal((await until((a) => a.status !== 503, 5_000)).status, 404, "the move recorded: the router answers as before")
    // (and serves an actor's call: a call made through the gate's reader, the router, once it is open. Run alone, this
    // is also the agent the run's sweep (run-agents-deleted) needs to see, DG14 alone making none otherwise)
    const c14 = Actor.client(Counter)(id("dg14c"))
    const n14 = await go(within(c14.add({ by: 1 })))
    assert.equal(await go(within(c14.add({ by: 1 }))), n14 + 1, "an actor's calls once the gate is open")
  } finally { setGate(JSON.stringify({ moved: PROTOCOL })) }
}
/** DG16 (decision 670): a held waker's queue does not grow with the gate's length, and its timer fires once. For each
 *  of two gate lengths, an actor called through the router (so it watches its reader, arming its waker a second time)
 *  sets one timer due 5 s into a gate shut by hand (DG14's secret: a lease of that length, never renewed). Past the
 *  gate's end and TIMER13_LATE, each of its new wakers' invocations is counted from its oplog, and its wake-ups and its
 *  value read from its own: the counts at the two lengths equal (a held waker sleeps in its invocation, `whileGated`;
 *  one that put itself off would run once a recheck, mutant `gate-recheck-enqueues`), no wake-up during either gate,
 *  and one add by the timer, twice 3 s apart. (The trace of 2026-12-21 that made it: 5 invocations, 4 wake-ups, at 20 s
 *  and at 60 s; DG13 run 8's 11 were the armings of an actor called more often before its gate.) */
const DG16 = "DG16 a held waker's queue does not grow with the gate's length, and its timer fires once after the gate"
const dg16 = async () => {
  const setGate = (text) => {
    const r = spawnSync("golem", ["secret", "create", "shemDeploy", "--type", "string", "--value", text, "--update-existing", "-L"], { cwd: dir, encoding: "utf8", timeout: 60_000 })
    if (r.status !== 0) throw new Error(`golem secret create exited ${r.status}: ${(r.stderr || r.stdout).slice(-300)}`)
  }
  const say = (l) => console.log(`# DG16: ${l}`)
  const seen = []
  try {
    for (const gateMs of [20_000, 60_000]) {
      const k = `dg16-${gateMs / 1000}`, W = Actor.client(Counter)(id(k))
      const wakersBefore = new Set((await agents(before.id)).map((a) => a.agentId.agentId).filter((n) => n.startsWith("ShemWaker(")))
      const n0 = await go(within(W.add({ by: 1 })))
      const t0 = Date.now(), due = t0 + 5_000, gateEnd = t0 + gateMs
      await go(W.add.triggerAt(new Date(due), { by: 1 }))
      setGate(JSON.stringify({ since: t0, renewed: t0, lease: gateMs }))
      await sleep(2_000)
      const wakers = (await agents(before.id)).filter((a) => a.agentId.agentId.startsWith("ShemWaker(") && !wakersBefore.has(a.agentId.agentId)).map((a) => a.agentId.agentId)
      assert.ok(wakers.length > 0, `gate ${gateMs} ms: no new waker of the actor's timer`)
      await sleep(Math.max(0, gateEnd + TIMER13_LATE - Date.now()))
      let invocations = 0
      const per = []
      for (const w of wakers) {
        const started = (await oplog(before.id, w)).filter((e) => e.entry.type === "AgentInvocationStarted")
        invocations += started.length
        per.push(`${w.slice(0, 22)}…: ${started.map((e) => e.entry.timestamp.slice(11, 23)).join(", ")}`)
      }
      const ticks = (await oplog(before.id, dplName(k))).filter((e) => e.entry.type === "AgentInvocationStarted" && JSON.stringify(e.entry).includes("~tick")).map((e) => Date.parse(e.entry.timestamp) - t0)
      say(`gate ${gateMs} ms: ${invocations} waker invocations (${per.join("; ")}); the actor's wake-ups at ${ticks.map((t) => `${t} ms`).join(", ")} (its timer due at 5000 ms, the gate ending at ${gateMs} ms)`)
      const first = await go(within(W.get()))
      await sleep(3_000)
      seen.push({ gateMs, invocations, ticks, want: n0 + 1, first, again: await go(within(W.get())) })
    }
    // (the two counts first, so that a queue that grows fails by them, by name, whatever else it does)
    assert.equal(seen[1].invocations, seen[0].invocations, `the held waker's queue grew with the gate's length: ${seen[0].invocations} waker invocations behind a gate of ${seen[0].gateMs} ms, ${seen[1].invocations} behind one of ${seen[1].gateMs} ms`)
    for (const g of seen) {
      assert.deepEqual(g.ticks.filter((t) => t >= 5_000 && t < g.gateMs - 2_000).map((t) => `${t} ms`), [], `gate ${g.gateMs} ms: a wake-up while the gate was shut`)
      assert.equal(g.first, g.want, `gate ${g.gateMs} ms: the timer's add, after the gate`)
      assert.equal(g.again, g.want, `gate ${g.gateMs} ms: the timer fired more than once`)
    }
  } finally { setGate(JSON.stringify({ moved: PROTOCOL })) }
}
let opened, before, compat, keptFn = [], runningFn = [], dueS2, dueC
// (`SHEM_GOLEM_DEPLOYS_ONLY=DG12`: that check alone, with no deploy, to look at it or at a mutant)
if (process.env.SHEM_GOLEM_DEPLOYS_ONLY === "DG12") {
  before = await mainComponent()
  await check(DG12, dg12)
  process.exit(failed ? 1 : 0)
}
// (`SHEM_GOLEM_DEPLOYS_ONLY=DG16`: that check alone, with no deploy)
if (process.env.SHEM_GOLEM_DEPLOYS_ONLY === "DG16") {
  before = await mainComponent()
  await check(DG16, dg16)
  process.exit(failed ? 1 : 0)
}
// (`SHEM_GOLEM_DEPLOYS_ONLY=DG14`: that check alone, with no deploy)
if (process.env.SHEM_GOLEM_DEPLOYS_ONLY === "DG14") {
  await check(DG14, dg14)
  process.exit(failed ? 1 : 0)
}
// (`SHEM_GOLEM_DEPLOYS_ONLY=DG15`: its deploys and rollbacks alone, DG15 then DG17, from v1, then v1 put back;
// `DG17`, that one alone)
if (process.env.SHEM_GOLEM_DEPLOYS_ONLY === "DG15" || process.env.SHEM_GOLEM_DEPLOYS_ONLY === "DG17") {
  before = await mainComponent()
  try { if (process.env.SHEM_GOLEM_DEPLOYS_ONLY === "DG15") { await check(DG15, dg15); await check(DG15K, dg15k) } await check(DG17, dg17) } finally { try { await deploy("v1", ["--skip-agent-updates"]) } catch (e) { failed = true; console.log(`not ok - deploys-restored: ${String(e?.message ?? e).split("\n")[0]}`) } writeYaml(yaml) }
  process.exit(failed ? 1 : 0)
}
// (`SHEM_GOLEM_DEPLOYS_ONLY=DG13`: its two deploys and checks alone, from v1, then v1 put back)
if (process.env.SHEM_GOLEM_DEPLOYS_ONLY === "DG13") {
  before = await mainComponent()
  try { await dg13() } catch (e) { failed = true; console.log(`not ok - deploys: ${String(e?.message ?? e).split("\n").slice(0, 6).join(" ")}`) }
  finally { try { await deploy("v1", ["--skip-agent-updates"]) } catch (e) { failed = true; console.log(`not ok - deploys-restored: ${String(e?.message ?? e).split("\n")[0]}`) } writeYaml(yaml) }
  process.exit(failed ? 1 : 0)
}
try {
  before = await mainComponent()
  // v1 is deployed already (the suite's own deploy): the work left open across the deploys
  opened = await go(Effect.gen(function* () {
    const open = {}
    for (const k of ["a", "b", "e"]) {
      const c = Actor.client(Counter)(id(k))
      yield* c.add({ by: 5 })
      const hold = yield* c.hold.submit(), watch = yield* c.watch.submit()
      yield* Effect.sleep(500)
      yield* c.push({ x: 1 })
      open[k] = { hold, watch }
    }
    // (H's hold, asked for by an actor: the holder's own invocation kept by a receipt)
    open.viaHold = yield* Actor.client(Holder)().viaHold.submit()
    for (const k of ["s1", "s2"]) yield* Actor.client(Counter)(id(k)).add({ by: 5 })
    // (DG16, decision 714: K's call made with a key, and its stream opened with one, an element out)
    const kc = Actor.client(Counter)(id("k"))
    assert.equal(yield* Idempotency.withIdempotencyKey(kc.add({ by: 5 }), `add-${run}`), 5)
    open.keyed = yield* Idempotency.withIdempotencyKey(kc.watch.submit(), `watch-${run}`)
    yield* kc.push({ x: 1 })
    yield* Effect.forEach(Array.from({ length: BULK }, (_, i) => i), (i) => Actor.client(Counter)(id(`n${i}`)).add({ by: 1 }), { concurrency: 8 })
    return open
  }))
  // S2's `add` kept for a time near the next deploy, and the function calls: one left running, one kept for that time
  // (whether each fires before or after the deploy's move reaches its agent is not assumed: DG6 and DG9 read which)
  dueS2 = Date.now() + 120_000
  dueC = dueS2
  await go(Effect.gen(function* () {
    yield* Actor.client(Counter)(id("s2")).add.triggerAt(new Date(dueS2), { by: 1 })
    yield* Fn.client(F1).trigger({ v: `b-${run}` })
  }), [Counter], [F1])
  // (its pooled worker, decision 598: the one whose claim slot holds a begun call of F1's name)
  for (let t = Date.now(); runningFn.length === 0 && Date.now() - t < 30_000; await sleep(500))
    runningFn = heldSlots().filter((s) => s.call.name === F1.name && s.call.began !== undefined).map((s) => s.worker)
  await go(Fn.client(F1).triggerAt(new Date(dueC), { v: `c-${run}` }), [], [F1])
  await sleep(2000)
  // (the kept call: an entry in a timer agent's pending map, decision 599)
  keptFn = timedPending().filter((e) => e.name === F1.name)
  console.log(`# v1: the running function call's worker: ${runningFn.join(", ") || "none found"}; the kept call: ${keptFn.map((e) => `${e.handle} in ${e.agent}`).join(", ") || "none found"}`)
  console.log("# v1: work left open")

  await check(DG12, dg12)

  compat = await deploy("compatible")
  const now = await mainComponent()
  // (ticket 32's trace: each agent this first move names mid-invocation and Suspended, looked at 30 s on; one still
  // behind diagnosed)
  {
    const line = compat.said.find((l) => /shemgolem:effect-main: \d+ Shem agents below/.test(l)) ?? ""
    const suspended = [...line.matchAll(/(Shem\w+\("[^"]*"\)) \(Suspended\)/g)].map((x) => x[1])
    if (suspended.length > 0) {
      await sleep(30_000)
      for (const name of suspended) {
        const m = await meta(now.id, name)
        console.log(`# v1 move: ${name}, named Suspended mid-invocation, 30 s on: ${m?.status} r${m?.componentRevision} of ${now.revision}`)
        if (m !== undefined && Number(m.componentRevision) < now.revision) await diagnose(now.id, name)
      }
    }
  }
  await check("DG11 every actor agent is moved by the deploy, and the deploy says how many and in how long", async () => {
    const line = compat.said.find((l) => /shemgolem:effect-main: \d+ Shem agents below/.test(l))
    assert.ok(line, `the deploy said nothing of the main component's agents: ${compat.said.join(" | ")}`)
    const [, below, asked] = line.match(/(\d+) Shem agents below revision \d+; (\d+) updates asked/).map(Number)
    // (every one asked, decision 669: one mid-invocation too, its update queued behind its invocation)
    assert.ok(below >= BULK + 6 && asked === below, line)
    const behind = []
    for (let i = 0; i < BULK; i++) { const m = await meta(now.id, dplName(`n${i}`)); if (Number(m?.componentRevision) !== now.revision) behind.push(`n${i} r${m?.componentRevision} ${m?.status}`) }
    assert.deepEqual(behind, [], "actors not on the new revision after the deploy")
    console.log(`# DG11: ${line.replace(/^.*deploy: /, "")}`)
  })
  await check("DG5 a queued update is applied before the agent's next message: an actor moved by the deploy answers its next message on the new code, its update applied before any invocation", async () => {
    assert.equal(await go(within(Actor.client(Counter)(id("s1")).version())), "compatible")
    const o = updatedBeforeInvoked(await oplog(now.id, dplName("s1")), compat.at)
    console.log(`# DG5: ${o.types.join(" ")}`)
  })
  await check("DG10 an agent updated to a new revision gets that revision's permission card: S1, made on v1, triggers an actor type only the new card reaches", async () => {
    // (nothing else makes a caller: v1 and every later version but this one never trigger it)
    assert.equal(await go(within(Actor.client(Counter)(id("s1")).version())), "compatible")
    let caller
    for (let t = Date.now(); caller === undefined && Date.now() - t < 30_000; await sleep(500))
      caller = (await agents(now.id)).find((w) => w.agentId.agentId.startsWith("ShemDplcaller("))
    assert.ok(caller, "no caller agent was made: S1's trigger of it was refused, so it runs with v1's card")
  })
  await check("DG16 the same key across a deploy is the same call: after its end it hears the kept end, during its run it attaches", () => go(Effect.gen(function* () {
    const c = Actor.client(Counter)(id("k"))
    const k = (key) => (e) => Idempotency.withIdempotencyKey(e, key)
    assert.equal(yield* within(k(`add-${run}`)(c.add({ by: 5 }))), 5, "the same key after the end, across the deploy: the kept end, not a second run")
    assert.equal(yield* within(c.get()), 5, "it ran once")
    const retry = yield* k(`watch-${run}`)(c.watch.submit())
    yield* c.push({ x: 2 })
    yield* c.stop()
    assert.deepEqual(yield* within(attached(Counter, opened.keyed)), { elements: [1, 200], end: "ok 100" }, "the stream v1 opened")
    assert.deepEqual(yield* within(attached(Counter, retry)), { elements: [1, 200], end: "ok 100" }, "the same key during the run, across the deploy: attached to it, told what it emitted before")
    const after = yield* k(`watch-${run}`)(c.watch.submit())
    assert.deepEqual(yield* within(attached(Counter, after)), { elements: [1, 200], end: "ok 100" }, "the same key after its end: its kept elements and end")
  })))
  await check("DG6 an actor's triggerAt kept across a deploy runs once, on the code its agent had when it fired; one armed after the move runs the new code", async () => {
    // (decision 509, in any ordering of the timer and the move: the agent's oplog says which came first, not the clock.
    // Before, this check took the deploy to end within 120 s of the timer's arming and failed when it took longer,
    // the first full run after ticket 32's A.3: the timer fired on the old code before the move reached it, which is
    // right. Mutants (scripts/receipt-retention-mutants.mjs): `fired-timer-kept` (a timer kept after it fires: it runs
    // twice) and `timer-never-woken` (no wake-up: neither timer runs))
    const s2 = Actor.client(Counter)(id("s2"))
    const n = await once(() => go(within(s2.get())), 6, Math.max(0, dueS2 - Date.now()) + 60_000)
    await sleep(3000)
    assert.equal(await go(within(s2.get())), 6, `its scheduled add (n ${n} once due) did not run exactly once`)
    const w = whereRan(await oplog(now.id, dplName("s2")), compat.at, (t) => t.includes("~tick"))
    assert.ok(w.started >= 0, `no wake-up of it since the deploy began: ${w.types.join(" ")}`)
    if (w.onNew) updatedBeforeInvoked(await oplog(now.id, dplName("s2")), compat.at)
    const m = await meta(now.id, dplName("s2"))
    assert.equal(Number(m?.componentRevision), now.revision, `not moved by the deploy (${m?.status} r${m?.componentRevision})`)
    console.log(`# DG6: the kept timer fired ${w.onNew ? "after its agent's update, on the new code" : "before its agent's update, on the old code"}: ${w.types.join(" ")}`)
    // (a second, armed once the deploy has moved the agent: it can only run the new code, with no update after it)
    const mark = Date.now()
    await go(s2.add.triggerAt(new Date(Date.now() + 5000), { by: 10 }), [Counter])
    const n2 = await once(() => go(within(s2.get())), 16, 60_000)
    await sleep(3000)
    assert.equal(await go(within(s2.get())), 16, `the timer armed after the move (n ${n2}) did not run exactly once`)
    const w2 = whereRan(await oplog(now.id, dplName("s2")), mark, (t) => t.includes("~tick"))
    assert.ok(w2.started >= 0 && w2.updated < 0 && !w2.types.includes("PendingUpdate"), `the timer armed after the move: no wake-up, or an update after it: ${w2.types.join(" ")}`)
    assert.equal(Number((await meta(now.id, dplName("s2")))?.componentRevision), now.revision, "its agent left the new revision")
  })
  await check("DG7 a function call running at a deploy is left on the code it began with, and the deploy says so", async () => {
    assert.ok(runningFn.length === 1, `the running call's worker was not found before the deploy: ${runningFn.join(", ")}`)
    const m = await meta(now.id, runningFn[0])
    assert.ok(m !== undefined, "the running call's worker is gone")
    assert.equal(Number(m.componentRevision), before.revision, `the running call's worker was moved (${m.status}, r${m.componentRevision}): its run replayed on the new code`)
    assert.ok(compat.said.some((l) => l.includes("mid-invocation, each finishing on its code and moved when it ends") && l.includes(runningFn[0])), `the deploy did not name it as left to finish on its code: ${compat.said.join(" | ")}`)
    console.log(`# DG7: ${runningFn[0]} ${m.status} r${m.componentRevision}`)
  })
  await check("DG9 a function call kept for later by triggerAt runs once, on the code of the pooled worker that ran it; one kept after the move runs the new code", async () => {
    // (decision 509, as DG6: the worker's own oplog says whether the run began before or after its update. v1's F never
    // ends, so a run on the old code is still running on the old revision; the later versions' F takes a number, so the
    // kept call's string argument ends the run at once on the new code. Decisions 598 and 599: the call waits in a
    // timer agent's pending map, and its `run` there claims a pooled worker and runs the call on it, so the worker that
    // ran it is found by the call's handle in the pooled workers' oplogs, and "once" is one run begun across all of
    // them, its entry gone from the timer agent. A worker made after the deploy has no update in its oplog: it is on
    // the new code if it is on the new revision. Mutant `timed-arm-unscheduled` (scripts/receipt-retention-mutants.mjs:
    // a timed call's `run` never scheduled))
    assert.equal(keptFn.length, 1, `the kept call was not found pending before the deploy: ${JSON.stringify(keptFn)}`)
    const { handle, agent } = keptFn[0]
    const ran = async (h, since, ms) => {
      let found = []
      for (const t = Date.now(); Date.now() - t < ms; await sleep(1000)) { found = await poolRuns(now.id, h, since); if (found.length > 0) return found }
      throw new Error(`${h}: no pooled worker began its run within ${ms} ms`)
    }
    const onNewOf = (r, m) => r.w.updated >= 0 ? r.w.updated < r.w.started : Number(m?.componentRevision) === now.revision
    await ran(handle, compat.at, Math.max(0, dueC - Date.now()) + 60_000)
    await sleep(3000)
    const runs = await poolRuns(now.id, handle, compat.at)
    assert.equal(runs.reduce((n, r) => n + r.w.starts, 0), 1, `its run began more than once: ${runs.map((r) => `${r.name} ${r.w.starts}`).join(", ")}`)
    assert.ok(!timedPending().some((e) => e.handle === handle), `its entry is still pending in ${agent} after its run`)
    const worker = runs[0].name, m = await meta(now.id, worker)
    assert.ok(m !== undefined && m.status !== "Failed", `the pooled worker failed or is gone (${m?.status})`)
    const onNew = onNewOf(runs[0], m)
    if (onNew) assert.ok(Number(m.componentRevision) === now.revision && finishedAfter(runs[0].entries, compat.at, runs[0].w), `run on the new code, yet not ended there (${m.status} r${m.componentRevision})`)
    else assert.ok(Number(m.componentRevision) < now.revision && /^(Running|Suspended)$/.test(m.status), `run before its worker's update, yet not still running the old code (${m.status} r${m.componentRevision})`)
    console.log(`# DG9: the kept call ran ${onNew ? "on the new code" : "before its worker's update, on the old code"}: ${worker} ${m.status} r${m.componentRevision}`)
    // (a second, kept once the deploy is over: its run on a pooled worker of the new revision, ending there)
    const known = new Set(timedPending().map((e) => e.handle))
    const mark = Date.now()
    await go(Fn.client(F2).triggerAt(new Date(Date.now() + 5000), { v: 7 }), [], [F2])
    const second = timedPending().find((e) => e.name === F2.name && !known.has(e.handle))
    assert.ok(second, "the call kept after the move is not pending in any timer agent")
    const [r2] = await ran(second.handle, mark, 60_000)
    await sleep(3000)
    const runs2 = await poolRuns(now.id, second.handle, mark)
    assert.equal(runs2.reduce((n, r) => n + r.w.starts, 0), 1, "the call kept after the move ran more than once")
    const m2 = await meta(now.id, r2.name)
    assert.ok(onNewOf(runs2[0], m2) && Number(m2?.componentRevision) === now.revision && finishedAfter(runs2[0].entries, mark, runs2[0].w), `the call kept after the move did not end on the new code (${r2.name} ${m2?.status} r${m2?.componentRevision})`)
  })

  await deploy("dropped")
  await check("DG1 a field removed without a transform: the actor is not hosted; its calls and open invocations end Unavailable", () => go(Effect.gen(function* () {
    const c = Actor.client(Counter)(id("a"))
    assert.match(describe(yield* Effect.exit(within(c.get()))), /^unavailable \(not run\): its state does not decode under the current Schemas/, "a call")
    assert.match((yield* within(attached(Counter, opened.a.hold))).end, /^unavailable \(ran\): its state does not decode/, "its open invocation's receipt")
    const w = yield* within(attached(Counter, opened.a.watch))
    assert.deepEqual(w.elements, [1]); assert.match(w.end, /^unavailable \(ran\): its state does not decode/, "its open stream's receipt")
  })))

  await deploy("droppedFixed")
  await check("DG2 the field removed with a transform: the actor is hosted again, its state as before the refused deploy", () => go(Effect.gen(function* () {
    const c = Actor.client(Counter)(id("a"))
    assert.equal(yield* within(c.version()), "droppedFixed")
    assert.equal(yield* within(c.get()), 5)
  })))
  await check("DG3 newest code wins: an actor untouched since v1 runs the new code with its state; its open invocation and stream go on under it", () => go(Effect.gen(function* () {
    const c = Actor.client(Counter)(id("e"))
    assert.equal(yield* within(c.version()), "droppedFixed")
    assert.equal(yield* within(c.get()), 5)
    yield* c.release({ x: 1 })
    assert.deepEqual(yield* within(attached(Counter, opened.e.hold)), { elements: [], end: "ok 600" }, "the open invocation, ended by the new code")
    yield* c.push({ x: 2 })
    yield* c.stop()
    assert.deepEqual(yield* within(attached(Counter, opened.e.watch)), { elements: [1, 200], end: "ok 100" }, "the open stream, its elements from both codes")
  })))

  await deploy("removed")
  await check("DG4 a method removed: its open invocation, an actor's request of it, and a new call of it over HTTP end Unavailable; the rest goes on", async () => {
    await go(Effect.gen(function* () {
      const c = Actor.client(CounterLess)(id("b"))
      assert.equal(yield* within(c.version()), "removed")
      assert.equal(yield* within(c.get()), 5)
      assert.equal((yield* within(attached(CounterLess, opened.b.hold))).end, "unavailable (ran): no such method hold", "the removed method's open invocation")
      // (H hosted again at its next call: there its open invocation of hold ends, and the holder hears it)
      assert.equal(yield* within(Actor.client(CounterLess)({ id: "h" }).get()), 0)
      assert.equal(yield* within(Effect.flatMap(Invocation.attach(Holder)(opened.viaHold), (x) => x)), "unavailable (ran): no such method hold", "an actor's open request of it")
      yield* c.push({ x: 3 })
      yield* c.stop()
      assert.deepEqual(yield* within(attached(CounterLess, opened.b.watch)), { elements: [1, 300], end: "ok 100" }, "the rest of the actor goes on")
    }), [CounterLess, Holder])
    await go(Effect.gen(function* () {
      assert.equal(describe(yield* Effect.exit(within(Actor.client(Counter)(id("b")).hold()))), "unavailable (not run): no such method hold", "over HTTP, from a caller with the earlier definition")
    }))
  })


  await dg13()
  await check(DG14, dg14)
  await check(DG16, dg16)
  await check(DG15, dg15)
  await check(DG15K, dg15k)
  await check(DG17, dg17)
} catch (e) {
  failed = true
  console.log(`not ok - deploys: ${String(e?.message ?? e).split("\n").slice(0, 6).join(" ")}`)
} finally {
  let restored
  try { restored = await deploy("v1", ["--skip-agent-updates"]) } catch (e) { failed = true; console.log(`not ok - deploys-restored: v1 not deployed back: ${String(e?.message ?? e).split("\n")[0]}`) }
  writeYaml(yaml)
  if (restored !== undefined) await check("DG8 a deploy with --skip-agent-updates says so and leaves every agent on its revision", async () => {
    assert.ok(restored.said.some((l) => /agent updates skipped/.test(l)), `the deploy did not say it skipped them: ${restored.said.join(" | ")}`)
    assert.ok(!restored.said.some((l) => /Shem agents below/.test(l)), "the deploy moved agents")
    const now = await mainComponent()
    const moved = []
    for (let i = 0; i < BULK; i++) { const m = await meta(now.id, dplName(`n${i}`)); if (m === undefined || Number(m.componentRevision) >= now.revision) moved.push(`n${i} r${m?.componentRevision}`) }
    assert.deepEqual(moved, [], "agents on the new revision")
  })
}
process.exit(failed ? 1 : 0)
