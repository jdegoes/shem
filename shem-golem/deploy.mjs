// shem-golem's deploy library (`shem-golem/deploy`, ticket 76): `deploy(options)` deploys without holding a request
// for the new code's load. `npm run deploy -- -L` (scripts/deploy.mjs, a thin wrapper) runs it with its arguments, and
// `shem deploy golem` calls it in process. Every argument in `args` goes to `golem deploy`, and the environment flags
// among them to the calls after it. It resolves to a typed result (below, `deploy`'s), never exits the process, and
// says what it does through `out` and `err` as the script always has (`shem-golem deploy: ...` lines).
//
// Golem switches traffic to a deployment's new revisions at once, and loads a revision's code into its executor on
// that revision's first use. On Golem 1.6.1 on macOS that load can take minutes (seen: 24 s to 138 s), waiting for a
// lock held while other code is unloaded, so a request that comes first waits for it, past Golem's 60 s cut-off for an
// HTTP request (README, Deploy). So this script:
//   0. runs `golem deploy` through a proxy of its own in front of Golem's REST API, which holds the deploy's last call,
//      the one that makes the staged revisions a deployment, current at once, while each changed component's staged
//      revision is loaded: a throwaway agent of the component's Shem mover (a durable agent type every Shem host has,
//      with nothing in its constructor) is made on the current revision and updated to the staged one, which loads its
//      code. Then the call goes on, and the deployment becomes current with its code loaded;
//   1. otherwise (another server's environment, whose CLI calls do not go through the proxy, or a staged revision that
//      could not be loaded so), the moment the environment's current deployment changes, switches it back to the one
//      before (Golem's rollback: it loads nothing, and takes milliseconds);
//   2. then loads each component's new revision while the old deployment serves traffic, by a throwaway mover too;
//   3. switches forward to the new deployment, which loads nothing either, and then deletes the throwaway movers; and
//   4. invokes `revision` on a new phantom of each component's `ShemReaper` and returns once each answers with the
//      deployed revision; and
//   5. moves each component's Shem actor agents (and its idle function workers) to the new revision, so the new code
//      runs them (ticket 13: newest code wins): update-agents.mjs, which says how, and reports (failing the deploy) any
//      update Golem refused or failed. `skipAgentUpdates` (the wrapper's `--skip-agent-updates`, not passed to `golem
//      deploy`, or `SHEM_GOLEM_SKIP_AGENT_UPDATES=1`; `SHEM_GOLEM_KEEP_AGENTS=1`, its earlier name, too) skips the step:
//      the agents stay on their revisions, and the deploy says so (the router still moves an actor's agent it
//      addresses).
// With step 0, no request ever gets an agent on a revision not yet loaded. With step 1, a request that comes between the
// deploy's switch and the switch back (`window`, printed, a few milliseconds) gets a router on the new revision, which
// waits for the load (20.2 s, once, on the main server). Any request that makes a new agent (every one through Shem's
// router) can also wait while the server compiles the upload or loads a revision, once its executor's component cache
// is full: Golem's own hold (README, Deploy), which this script cannot avoid. With no earlier deployment, or a
// component without a mover on both revisions (an earlier provider's), or no access to Golem's REST API
// (`SHEM_GOLEM_API_URL` and `SHEM_GOLEM_API_TOKEN`, by default the local server's), that component is loaded at step 4
// instead, after traffic has switched to it.
// Every step is bounded: each REST call by `REST_BOUND`, each `golem` command by `GOLEM_BOUND`, `golem deploy` (step 0's
// loads within it) and the loads of step 2 by `LOAD_BOUND` each, step 4 by `LOAD_BOUND` in all. SIGINT, SIGTERM and
// SIGHUP (the wrapper's; in process, `signal` aborted, its reason the signal's name) are acted on at once: the `golem`
// command running then is stopped (SIGTERM), a wait is cut short, and the deploy ends with 130; but a REST call already sent is let finish (each bounded by `REST_BOUND`, the proxy's by `LOAD_BOUND`), so
// that nothing it started changes anything after it has said where things are: a mover being made is made, then
// deleted with the others, and a held call already sent on is answered. A signal during step 0 before the held call is
// sent on leaves the earlier deployment current (the call is refused). Once it has switched back, every way out (a
// failure, a bound reached, a signal) switches forward first, then deletes the throwaway movers (through the REST API,
// each call bounded by `REST_BOUND`). The switch forward is tried three times; if Golem's REST API still refuses it, the
// script says which deployment to switch to (`golem deploy --revision <n>`) and exits non-zero. Every way out after a
// signal or a failure then reads the current deployment again and says which it is, and whether its new revisions were
// loaded before it. SIGKILL cannot be handled.
//
// The application did not start (exit 3): a component whose initialization fails (`hostApp` marks its error with
// `DID_NOT_START`, which Golem passes on in the error of an agent's creation or invocation, or of the build) is not
// waited for: its mover's creation or its reaper's answer says so, and the deploy ends there. If it had switched back,
// the earlier deployment stays current (the new one never served), and it says the `golem deploy --revision` that
// switches forward.
import { spawn } from "node:child_process"
import { createServer } from "node:http"
import { existsSync, readFileSync } from "node:fs"
import { dirname as parentOf, join as joinPath } from "node:path"
import { updateAgents } from "./update-agents.mjs"
import { SDK } from "./generate.mjs"

/** The Golem Effect SDK versions this Shem supports: the one it is built and tested with (this package's; ticket 108,
 *  decision 515). Golem 1.6.5's build moves a project's SDK to the one it ships with; the deploy refuses another. */
export const SUPPORTED_SDK = [SDK]
/** The Golem Effect SDK installed for the application in `cwd`: its version from the nearest
 *  node_modules/@golemcloud/effect-golem/package.json at or above `cwd`, or undefined (none installed). */
export const installedSdk = (cwd) => {
  for (let dir = cwd; ; dir = parentOf(dir)) {
    const file = joinPath(dir, "node_modules", "@golemcloud", "effect-golem", "package.json")
    if (existsSync(file)) { try { return String(JSON.parse(readFileSync(file, "utf8")).version) } catch { return undefined } }
    if (parentOf(dir) === dir) return undefined
  }
}

/** What hostApp's error says when the application's Layer fails as its component initializes (src/app-host.ts). */
export const DID_NOT_START = "the application did not start"
/** Golem's lines that say its server was not reached, or that it refused the credentials. */
const UNREACHABLE = /connection refused|tcp connect error|error trying to connect|ECONNREFUSED|failed to connect|dns error/i
const UNAUTHORIZED = /\b401\b|unauthori[sz]ed|authentication failed|invalid token/i

/** The arguments that select where to deploy, which the calls after the deploy need too. */
export const whereOf = (args) => {
  const selecting = new Set(["-L", "--local", "-C", "--cloud"])
  const valued = new Set(["-E", "--environment", "--profile", "-A", "--app-manifest-path", "-P", "--preset", "--config-dir"])
  const where = []
  for (let i = 0; i < args.length; i++) {
    if (selecting.has(args[i]) || args[i] === "-X" || args[i] === "--disable-app-manifest-discovery") where.push(args[i])
    else if (valued.has(args[i]) && i + 1 < args.length) where.push(args[i], args[++i])
    else if ([...valued].some((v) => args[i].startsWith(`${v}=`))) where.push(args[i])
  }
  return where
}
/** How long one REST call, one `golem` command, and `golem deploy` or one component's load (and step 4 in all) may take.
 *  Measured (2026-12-12): REST calls take milliseconds (the switch 3 ms to 12 ms), and 30 s is three times the bound
 *  Shem's provider gives each (10 s); `golem` commands other than the deploy take under a second; a whole deploy
 *  (`golem deploy` and both loads) took up to 61 s, and one load up to 23.1 s, on a server whose component cache was
 *  full, and a load took 97 s to 138 s on the server of about 150 deployments before this script loaded revisions
 *  ahead (README, Deploy): ten minutes is over four times that slowest load. */
const REST_BOUND = 30_000, GOLEM_BOUND = 5 * 60_000, LOAD_BOUND = 10 * 60_000
const json = (text) => JSON.parse(text.slice(text.search(/[[{]/)))

/** A read of the environment's history that could not be made: `kind` "unreachable" (Golem's server not reached),
 *  "unauthorized" (the credentials refused), "none" (no component deployed in that environment) or "failed". */
export class HistoryError extends Error {
  constructor(kind, message) { super(message); this.kind = kind }
}
const kindOfFailure = (text) => UNREACHABLE.test(text) ? "unreachable" : UNAUTHORIZED.test(text) ? "unauthorized" : "failed"
/** The environment `args` select, and a GET of Golem's REST API (`env`'s `SHEM_GOLEM_API_URL` and
 *  `SHEM_GOLEM_API_TOKEN`, the local server's by default) that rejects with a HistoryError. */
const historyOf = async ({ args, env, cwd }) => {
  const listed = await new Promise((done) => {
    const child = spawn("golem", ["component", "list", ...whereOf(args), "--format", "json"], { cwd, env, stdio: ["ignore", "pipe", "pipe"], timeout: GOLEM_BOUND })
    let stdout = "", stderr = ""
    child.stdout.on("data", (d) => { stdout += d })
    child.stderr.on("data", (d) => { stderr += d })
    child.on("error", (e) => done({ status: 1, stdout, stderr: String(e?.message ?? e) }))
    child.on("close", (status) => done({ status, stdout, stderr }))
  })
  if (listed.status !== 0) {
    const said = (listed.stderr || listed.stdout).trim()
    throw new HistoryError(kindOfFailure(said), `golem component list failed: ${said.split("\n")[0]}`)
  }
  let environment
  try { environment = json(listed.stdout).components?.[0]?.environmentId } catch { environment = undefined }
  if (environment === undefined) throw new HistoryError("none", "no component is deployed in that environment")
  const api = (env.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
  /** A REST call (GET, or `init.method` with `init.body`): its JSON, or a HistoryError. */
  const get = async (path, init = {}) => {
    const method = init.method ?? "GET"
    let r
    try {
      r = await fetch(`${api}/v1/${path}`, { method, ...(init.body === undefined ? {} : { body: init.body }),
        headers: { authorization: `Bearer ${env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"}`, ...(init.body === undefined ? {} : { "content-type": "application/json" }) },
        signal: AbortSignal.timeout(REST_BOUND) })
    } catch (e) { throw new HistoryError("unreachable", `${method} ${path}: ${String(e?.cause?.code ?? e?.message ?? e)}`) }
    const text = await r.text()
    if (!r.ok) throw new HistoryError(r.status === 401 || r.status === 403 ? "unauthorized" : "failed", `${method} ${path}: ${r.status} ${text.slice(0, 300)}`)
    return text === "" ? undefined : JSON.parse(text)
  }
  return { environment, get }
}

/**
 * The current deployment of the environment `args` select (as `deploy`'s do: `-L`, `-A <manifest>`, ...), read from
 * Golem's REST API (`env`'s `SHEM_GOLEM_API_URL` and `SHEM_GOLEM_API_TOKEN`, the local server's by default):
 * `{ environment, deployment }`, `deployment` undefined when the environment has none yet. Rejects with a HistoryError
 * when it cannot be read (no component deployed there, `golem` failing, the REST API refusing).
 */
export const currentDeployment = async ({ args = [], env = process.env, cwd = process.cwd() } = {}) => {
  const { environment, get } = await historyOf({ args, env, cwd })
  const deployment = (await get(`envs/${environment}`))?.currentDeployment?.deploymentRevision
  return { environment, deployment: typeof deployment === "number" ? deployment : undefined }
}

/**
 * The deployments Golem keeps of the environment `args` select (ticket 77), newest first: `{ environment, current,
 * deployments }`, each deployment `{ revision, version, hash, created, components }` (`version` the label the deploy
 * gave it, `created` its time when Golem says it, else null; `components` each component's revision in it, `{ name,
 * revision }`), `current` the current deployment's revision. Golem's REST API: the environment's deployments
 * (`GET /v1/envs/{env}/deployments`, paged) and each one's components. Rejects with a HistoryError.
 */
export const deployments = async ({ args = [], env = process.env, cwd = process.cwd() } = {}) => {
  const { environment, get } = await historyOf({ args, env, cwd })
  const current = (await get(`envs/${environment}`))?.currentDeployment?.deploymentRevision
  const listed = []
  for (let cursor, pages = 0; pages < 100; pages++) {
    const page = await get(`envs/${environment}/deployments${cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`}`)
    listed.push(...(Array.isArray(page) ? page : page?.values ?? []))
    cursor = Array.isArray(page) ? undefined : page?.cursor ?? page?.nextCursor
    if (cursor === undefined || cursor === null) break
  }
  const revisionOf = (d) => Number(d.revision ?? d.deploymentRevision)
  const all = await Promise.all(listed.map(async (d) => {
    const revision = revisionOf(d)
    const components = ((await get(`envs/${environment}/deployments/${revision}/components`))?.values ?? [])
      .map((c) => ({ name: String(c.componentName), revision: Number(c.revision) }))
      .sort((a, b) => a.name.localeCompare(b.name))
    const created = d.createdAt ?? d.created ?? d.timestamp
    return { revision, version: typeof d.version === "string" && d.version !== "" ? d.version : null, hash: d.deploymentHash ?? null,
      created: typeof created === "string" ? created : null, components }
  }))
  return { environment, current: typeof current === "number" ? current : undefined, deployments: all.sort((a, b) => b.revision - a.revision) }
}
/** `golem` with `a`, in `cwd` with `env`, within GOLEM_BOUND: `{ status, stdout, stderr }`. */
const cliRun = (a, { cwd, env }) => new Promise((done) => {
  const child = spawn("golem", a, { cwd, env, stdio: ["ignore", "pipe", "pipe"], timeout: GOLEM_BOUND })
  let stdout = "", stderr = ""
  child.stdout.on("data", (d) => { stdout += d })
  child.stderr.on("data", (d) => { stderr += d })
  child.on("error", (e) => done({ status: 1, stdout, stderr: String(e?.message ?? e) }))
  child.on("close", (status) => done({ status, stdout, stderr }))
})
/**
 * Asks each of `actors` (`{ component, agent }`, actor agents) for its inspection, with `golem agent invoke` (`args`
 * selecting the environment, in `cwd`, four at a time): the invocation wakes the agent, so an update queued for it is
 * applied first, and its `inspect` reads its snapshot with the code it now runs, as a call would (ticket 77, criterion 3).
 * Resolves to `{ undecodable, unknown }`: each actor whose state that code cannot read, `{ component, agent, actor, key,
 * reason }`, and each whose inspection was not answered, `{ component, agent, reason }`.
 */
const readable = async ({ actors, args, cwd, env }) => {
  const undecodable = [], unknown = []
  const ask = (a) => cliRun(["agent", "invoke", ...args, "--no-stream", "--format", "json", a.agent, "inspect"], { cwd, env })
  const queue = [...actors]
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    for (let a; (a = queue.shift()) !== undefined;) {
      const r = await ask(a)
      let text
      try { text = json(r.stdout.split("\n").filter((l) => l.includes('"agent.invoke"')).pop() ?? "").resultJson?.value?.value } catch { text = undefined }
      if (r.status !== 0 || typeof text !== "string") { unknown.push({ ...a, reason: cliSaid(r).slice(0, 300) || `golem agent invoke exited ${r.status}` }); continue }
      let inspected
      try { inspected = JSON.parse(text) } catch { inspected = undefined }
      if (inspected !== null && inspected !== undefined && inspected.readable === false)
        undecodable.push({ ...a, actor: String(inspected.actor), key: String(inspected.key), reason: String(inspected.reason ?? "its state does not decode") })
    }
  }))
  return { undecodable, unknown }
}

/**
 * Makes an earlier deployment of the environment `args` select current again, and moves Shem's agents to it (ticket 77;
 * decisions 509 and 513: the deploy's move, the same step 5 a deploy runs, no register). `to` is a deployment revision
 * (default: the latest before the current one). Golem's rollback (`PUT /v1/envs/{env}/current-deployment`, as the deploy
 * switches back) loads nothing; then every Shem actor agent and idle function worker not on the deployment's revision of
 * its component, newer or older, is updated to it, unless `skipAgentUpdates`. State is not rolled back: each actor keeps
 * its state, and one whose snapshot the earlier code cannot decode is not hosted. So each moved actor is then asked
 * whether its code reads its state (`readable`), and each that does not is named: on `err` and in
 * `agents.undecodable`, `{ component, agent, actor, key, reason }`, and the rollback exits 1. Its calls answer
 * `Unavailable` (`StateUndecodable`).
 *
 * Resolves to `{ code, failure, deployment, previous, agents }`: `code` 0 rolled back and every agent moved; 1 some agent
 * left (each in `agents.failed`) or Golem refused the switch; 2 a usage mistake (`to` names no deployment, or the current
 * one; no earlier deployment); 3 Golem not reached; 4 credentials refused. `deployment` the deployment now current (as
 * `deployments` lists it), `previous` the one current before; `agents` `{ moved, skipped, failed, undecodable }`. Rejects only for a
 * bug. `out` and `err` take its lines.
 */
export const rollback = async ({ args = [], env = process.env, cwd = process.cwd(), to, skipAgentUpdates = false, out = (l) => process.stdout.write(`${l}\n`), err = (l) => process.stderr.write(`${l}\n`), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), bound } = {}) => {
  const say = (l) => out(`shem-golem rollback: ${l}`)
  const result = { code: 0, failure: null, deployment: null, previous: null, agents: { moved: 0, skipped: skipAgentUpdates, failed: [], undecodable: [] } }
  const failed = (code, kind, message) => ({ ...result, code, failure: { kind, message } })
  const codeOf = (kind) => kind === "unreachable" ? 3 : kind === "unauthorized" ? 4 : kind === "none" ? 2 : 1
  try {
    const listed = await deployments({ args, env, cwd })
    const { environment, get } = await historyOf({ args, env, cwd })
    const current = listed.deployments.find((d) => d.revision === listed.current)
    if (current === undefined) return failed(2, "mistake", "the environment has no current deployment")
    const target = to === undefined
      ? listed.deployments.find((d) => d.revision < current.revision)
      : listed.deployments.find((d) => d.revision === Number(to))
    if (target === undefined) return failed(2, "mistake", to === undefined ? `no deployment before the current one (${current.revision})` : `no deployment ${to} in that environment (it has ${listed.deployments.map((d) => d.revision).join(", ")})`)
    if (target.revision === current.revision) return failed(2, "mistake", `deployment ${target.revision} is the current one`)
    result.previous = current
    say(`switching environment ${environment} from deployment ${current.revision} to ${target.revision}`)
    // (Golem's switch names the record of the current deployment it replaces, its `revision`, as the deploy's switch does)
    const record = (await get(`envs/${environment}`))?.currentDeployment
    if (record?.deploymentRevision !== current.revision) return failed(1, "failed", `the current deployment changed while rolling back (now ${record?.deploymentRevision})`)
    await get(`envs/${environment}/current-deployment`, { method: "PUT", body: JSON.stringify({ currentRevision: record.revision, deploymentRevision: target.revision }) })
    const now = (await get(`envs/${environment}`))?.currentDeployment?.deploymentRevision
    if (now !== target.revision) return failed(1, "failed", `Golem did not make deployment ${target.revision} current (it is ${now})`)
    result.deployment = { ...target }
    say(`deployment ${target.revision} is current`)
    if (skipAgentUpdates) { say("agent updates skipped (--skip-agent-updates): every Shem agent stays on its revision, on its code, until something moves it"); return result }
    // (the deploy's move, step 5: each component's agents to its revision in that deployment, from newer revisions too)
    // (the agent types of the deployment now current, as the deploy reads them)
    const typed = await cliRun(["agent-type", "list", ...args, "--format", "json"], { cwd, env })
    if (typed.status !== 0) return failed(1, "failed", `golem agent-type list failed: ${cliSaid(typed).slice(0, 300)}`)
    const types = new Map()
    for (const t of json(typed.stdout).agentTypes ?? []) {
      const c = t.implementedBy.componentName
      types.set(c, [...(types.get(c) ?? []), t.agentType])
    }
    const ids = new Map(((await get(`envs/${environment}/deployments/${target.revision}/components`))?.values ?? []).map((c) => [String(c.componentName), String(c.id)]))
    const components = target.components.map((c) => ({ name: c.name, id: ids.get(c.name), revision: c.revision, types: types.get(c.name) ?? [] })).filter((c) => c.id !== undefined)
    const rest = (path, init = {}) => get(path, init)
    const moved = await updateAgents({ rest, say, err: (l) => err(l), components, sleep, ...(bound === undefined ? {} : { bound }) })
    result.agents.moved = moved.moved
    result.agents.failed = [...moved.failed]
    // (each moved actor asked whether the rolled-back code reads its state: ticket 77, criterion 3)
    if (moved.actors.length > 0) {
      say(`asking the ${moved.actors.length} moved actors whether the rolled-back code reads their state`)
      const read = await readable({ actors: moved.actors, args, cwd, env })
      for (const u of read.undecodable) err(`shem-golem rollback: ${u.component}: ${u.agent} is not hosted: its state does not decode under the rolled-back code, so its calls answer Unavailable: ${u.reason}`)
      for (const u of read.unknown) err(`shem-golem rollback: ${u.component}: ${u.agent} did not answer whether it reads its state: ${u.reason}`)
      result.agents.undecodable = read.undecodable
      result.agents.failed.push(...read.unknown.map((u) => ({ component: u.component, agent: u.agent, reason: `not known whether the rolled-back code reads its state: ${u.reason}` })))
      if (read.undecodable.length > 0) return failed(1, "undecodable", `${read.undecodable.length} actor${read.undecodable.length === 1 ? "'s" : "s'"} state does not decode under the rolled-back code (above)`)
      if (read.unknown.length > 0) return failed(1, "agents-left", "some actors did not say whether they read their state (above)")
    }
    if (!moved.clean) return failed(1, "agents-left", "some agents were not moved to the rolled-back code (above)")
    return result
  } catch (e) {
    if (e instanceof HistoryError) return failed(codeOf(e.kind), e.kind === "none" ? "mistake" : e.kind, e.message)
    throw e
  }
}
/** What a failed CLI call said, for an error: its first lines (the error and its cause; a trap's backtrace follows) and
 *  its last. Its last 300 characters alone were a trap's backtrace, without the trap's cause (2026-12-14). */
const cliSaid = (r) => { const t = (r.stderr || r.stdout).replace(/\s+/g, " ").trim(); return t.length <= 1100 ? t : `${t.slice(0, 800)} … ${t.slice(-300)}` }
class Stopped extends Error {}
/** The application did not start: its component's initialization failed. */
class DidNotStart extends Error {}
/** Some agents were not moved to the new code (step 5). */
class AgentsLeft extends Error {}
/** Why the application did not start, when what was said carries `DID_NOT_START`: the rest of that line after it. */
const didNotStart = (text) => {
  const at = String(text ?? "").indexOf(DID_NOT_START)
  if (at < 0) return undefined
  const why = String(text).slice(at + DID_NOT_START.length).split("\n")[0].replace(/^[:\s]+/, "").replace(/["\\]+$/, "").trim()
  return why === "" ? "its initialization failed" : why
}

/**
 * Deploys. Options:
 * - `args`: what goes to `golem deploy` (`-L`, `-A <manifest>`, ...);
 * - `skipAgentUpdates`: step 5 skipped;
 * - `cwd`: where `golem` runs (default this process's);
 * - `env`: the environment read (`SHEM_GOLEM_API_URL`, `SHEM_GOLEM_API_TOKEN`, `GOLEM_BUILTIN_LOCAL_URL`,
 *   `SHEM_GOLEM_AGENT_API_URL`) and given to `golem` (default this process's);
 * - `out`, `err`: each line the deploy says, and each it says went wrong (default this process's stdout and stderr);
 * - `golemOutput`: `golem deploy`'s own lines, each given to it (else they go to this process's stdout and stderr as they
 *   are);
 * - `signal`: an AbortSignal whose abort acts as a signal does (its reason, a string, named as the signal).
 *
 * Resolves to `{ code, failure, deployment, components, held, window, agents, forward }`: `code` the exit code the
 * script ends with (0 deployed; 1 failed; 2 the build left a Golem Effect SDK this Shem does not support, nothing
 * deployed; 3 the application did not start, or Golem was not reached; 4 credentials refused; 130 stopped); `failure`,
 * when not 0, `{ kind, message }` (`kind`: "stopped", "did-not-start", "unreachable", "unauthorized", "agents-left",
 * "unsupported-sdk" or "failed"); `deployment` the deployment current at the end (null when
 * not known); `components` each component's revision its reaper answered, `{ name, revision }`; `held` whether the
 * deployment became current with its new revisions loaded (step 0), and `window`, the milliseconds between its switch and
 * the switch back otherwise; `agents` `{ moved, skipped, failed }` (step 5: the updates asked, and each agent left on its
 * old code, `{ component, agent, reason }`); `forward` the command that switches forward, when the earlier deployment is
 * still current.
 */
export const deploy = async (options = {}) => {
  const args = [...(options.args ?? [])]
  const where = whereOf(args)
  const baseEnv = options.env ?? process.env
  const skipAgentUpdates = options.skipAgentUpdates ?? (baseEnv.SHEM_GOLEM_SKIP_AGENT_UPDATES === "1" || baseEnv.SHEM_GOLEM_KEEP_AGENTS === "1")
  const cwd = options.cwd ?? process.cwd()
  const out = options.out ?? ((line) => console.log(line))
  const errLine = options.err ?? ((line) => console.error(line))
  const say = (s) => out(`shem-golem deploy: ${s}`)
  // (golem.yaml gives the agents SHEM_GOLEM_AGENT_API_URL as their REST API's URL: by default the main local server's; npm
  // test and npm run properties set their throwaway server's, scripts/golem-server.mjs. Not SHEM_GOLEM_API_URL, the
  // deploy's own, which deploy-check points at proxies of its own)
  const golemEnv = { ...baseEnv, SHEM_GOLEM_AGENT_API_URL: baseEnv.SHEM_GOLEM_AGENT_API_URL ?? "http://localhost:9881" }
  const api = (baseEnv.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
  const token = baseEnv.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
  /** The typed result, filled in as the deploy goes. */
  const result = { code: 0, failure: undefined, deployment: null, components: [], held: false, window: undefined,
    agents: { moved: 0, skipped: skipAgentUpdates, failed: [] }, forward: undefined }
  /** Golem's own lines that said its server was not reached, or that it refused the credentials, or that the
   *  application did not start (seen only when `golemOutput` is given: the lines then pass through here). */
  const golemSaid = { unreachable: false, unauthorized: false, didNotStart: undefined }
  const ended = (code, kind, message) => {
    result.code = code
    if (code !== 0) result.failure = { kind, message }
    return result
  }

  // (a signal: noted, the `golem` command running stopped, a wait cut short; acted on by the step that sees it)
  let signalled
  const running = new Set()
  const waking = new Set()
  const onSignal = (signal) => {
    signalled ??= signal
    for (const child of running) child.kill("SIGTERM")
    for (const wake of waking) wake()
  }
  if (options.signal !== undefined) {
    if (options.signal.aborted) onSignal(String(options.signal.reason ?? "SIGINT"))
    else options.signal.addEventListener("abort", () => onSignal(typeof options.signal.reason === "string" ? options.signal.reason : "SIGINT"), { once: true })
  }
  const stopIfSignalled = () => { if (signalled !== undefined) throw new Stopped(`stopped by ${signalled}`) }
  /** A wait, cut short by a signal. */
  const sleep = (ms) => new Promise((resolve) => {
    const wake = () => { clearTimeout(timer); waking.delete(wake); resolve() }
    const timer = setTimeout(wake, ms)
    waking.add(wake)
  })
  /** A `golem` command, bounded (stopped with SIGKILL at `bound`), stopped by a signal: its status, output and whether its
   *  bound stopped it. `inherit`: its output goes to this script's. */
  const golem = (a, { bound = GOLEM_BOUND, inherit = false, env } = {}) => new Promise((resolve) => {
    if (signalled !== undefined) return resolve({ status: 1, stdout: "", stderr: `not run: stopped by ${signalled}`, timedOut: false })
    // (inherited: to this process's stdout and stderr as they are, or, with `golemOutput`, each line to it)
    const piped = inherit && options.golemOutput !== undefined
    const child = spawn("golem", a, { cwd, env: { ...golemEnv, ...(env ?? {}) }, stdio: inherit && !piped ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "pipe"] })
    running.add(child)
    let stdout = "", stderr = "", timedOut = false
    const lines = () => {
      let pending = ""
      const one = (line) => {
        if (UNREACHABLE.test(line)) golemSaid.unreachable = true
        else if (UNAUTHORIZED.test(line)) golemSaid.unauthorized = true
        golemSaid.didNotStart ??= didNotStart(line)
        options.golemOutput(line)
      }
      return { data: (d) => { const all = (pending + d).split("\n"); pending = all.pop(); for (const l of all) one(l) }, end: () => { if (pending !== "") one(pending); pending = "" } }
    }
    const o = piped ? lines() : undefined, e = piped ? lines() : undefined
    child.stdout?.on("data", (d) => { if (piped) o.data(String(d)); else stdout += d })
    child.stderr?.on("data", (d) => { if (piped) e.data(String(d)); else stderr += d })
    const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL") }, bound)
    const done = (status) => { o?.end(); e?.end(); clearTimeout(timer); running.delete(child); resolve({ status, stdout, stderr: timedOut ? `${stderr}\n(stopped at its bound, ${bound} ms)` : stderr, timedOut }) }
    child.on("error", (e) => { stderr += String(e); done(1) })
    child.on("close", (code) => done(code ?? 1))
  })
  const rest = async (path, init = {}) => {
    const r = await fetch(`${api}/v1/${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, signal: init.signal ?? AbortSignal.timeout(REST_BOUND) })
    const text = await r.text()
    if (!r.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${r.status} ${text.slice(0, 300)}`)
    return text === "" ? undefined : JSON.parse(text)
  }
  const switchTo = async (env, deployment) => {
    const { currentDeployment } = await rest(`envs/${env}`)
    if (currentDeployment.deploymentRevision === deployment) return
    await rest(`envs/${env}/current-deployment`, { method: "PUT", body: JSON.stringify({ currentRevision: currentDeployment.revision, deploymentRevision: deployment }) })
  }

  /** The throwaway movers made, `{ component, name }`, each deleted on every way out, after the switch forward, through
   *  the REST API (each call bounded by `REST_BOUND`): `true` once none is left. */
  const movers = [], allMovers = []
  /** A REST call that does not throw: `{ ok, why }`. */
  const tryRest = async (path, init) => { try { await rest(path, init); return { ok: true } } catch (e) { return { ok: false, why: String(e?.message ?? e).split("\n")[0] } } }
  /** Loads a component's revision `revision` (made, or staged and not yet deployed) by a throwaway agent of its Shem mover
   *  `type`, made on the component's current revision and updated to that one (automatically), which loads its code;
   *  waits until the agent runs it, at most `LOAD_BOUND`: whether it does. The mover is made by this script's own REST
   *  call, whose answer is always awaited, a signal's too (at most `REST_BOUND`): a `golem agent new` stopped by a signal
   *  after its request reached Golem left a mover made after its deletion was asked for (the fifth audit). */
  const loadWithMover = async (component, id, type, revision) => {
    const t = Date.now()
    const name = `${type}("shem-golem-deploy-${t}")`
    movers.push({ component: id, name }); allMovers.push(movers.at(-1))
    say(`${component}: loading revision ${revision} with ${name}`)
    // (bounded as the load is, LOAD_BOUND, not as a REST call: Golem holds an agent's creation while it compiles a
    // revision, and here held the mover's past 30 s, 2026-12-13 on the main server, which failed the deploy; after a
    // signal, at most REST_BOUND more)
    const creating = new AbortController()
    let bound = setTimeout(() => creating.abort(new Error(`timeout: no answer within ${LOAD_BOUND} ms`)), signalled === undefined ? LOAD_BOUND : REST_BOUND)
    const cut = () => { clearTimeout(bound); bound = setTimeout(() => creating.abort(new Error(`timeout: no answer within ${REST_BOUND} ms of the signal`)), REST_BOUND) }
    waking.add(cut)
    const made = await tryRest(`components/${id}/workers`, { method: "POST", body: JSON.stringify({ name, env: {} }), signal: creating.signal })
    clearTimeout(bound); waking.delete(cut)
    // (a creation cut off by its bound may still be made: said, as the mover may then be left)
    if (!made.ok) allMovers.find((m) => m.name === name).unsure = /abort|timeout/i.test(made.why)
    say(`${component}: ${name} ${made.ok ? "made" : `not made (${made.why})`} in ${Date.now() - t} ms`)
    stopIfSignalled()
    // (its component's initialization failed: no load to wait for)
    const notStarted = made.ok ? undefined : didNotStart(made.why)
    if (notStarted !== undefined) return { loaded: false, shown: notStarted, didNotStart: `${component}: ${notStarted}` }
    const updated = made.ok && (await tryRest(`components/${id}/workers/${encodeURIComponent(name)}/update`, { method: "POST", body: JSON.stringify({ mode: "automatic", targetRevision: Number(revision) }) })).ok
    let on
    for (const deadline = t + LOAD_BOUND; updated && Date.now() < deadline; await sleep(1000)) {
      stopIfSignalled()
      const got = await golem(["agent", "get", ...where, name, "--format", "json"], { bound: Math.min(GOLEM_BOUND, Math.max(1000, deadline - Date.now())) })
      stopIfSignalled()
      on = /"componentRevision":\s*(\d+)/.exec(got.stdout)?.[1]
      if (on === String(revision) || /failed-?update/i.test(got.stdout)) break
      const notStarted = didNotStart(got.stdout) ?? didNotStart(got.stderr)
      if (notStarted !== undefined) return { loaded: false, shown: notStarted, didNotStart: `${component}: ${notStarted}` }
    }
    if (on === String(revision)) return { loaded: true, ms: Date.now() - t }
    return { loaded: false, shown: !made.ok ? made.why : !updated ? "its update was refused" : `on ${on}` }
  }
  /** Moves a component's pool inboxes (`<inbox type>("pool-2-<n>")`, n < 16: INBOX_POOL and POOL in src/shem-golem.ts;
   *  its inbox type is its mover type's name with `Inbox` for `Mover`) to `revision`, once that revision is loaded and
   *  before its deployment is current: each one that exists on an earlier revision is updated (manually: by its snapshot)
   *  and waited for, at most POOL_BOUND, all at once. An update stops its inbox for as long as it takes: made by the
   *  reaper's `pool` after the deployment had become current, one took 13.4 s, every call of its pool slot behind it (the
   *  second server, 2026-12-12, while the deploy still ran). Made here, this deploy's own loads are over and the inbox's
   *  new code is loaded. Says how long it took; an inbox it could not move is said, and moved by the reaper's `pool`. */
  const POOL_BOUND = 60_000
  const movePool = async (component, id, moverType, revision) => {
    const t = Date.now(), type = moverType.replace(/Mover$/, "Inbox")
    // (only onto a revision whose inbox is this pool's: its methods include `sweep`; an earlier provider's is not moved)
    // (not the senders: a sender calls actors' agents, and an agent on a revision no current deployment has is refused
    // a call by type, "invalid-type", which failed a router's send mid-deploy (deploy-router-within-golem-hold, 2026-12-17);
    // the reaper's `pool` moves them once the deployment is current, as it makes them, deploy-senders-current)
    const meta = await rest(`components/${id}/revisions/${revision}`).catch(() => undefined)
    if (meta?.metadata?.agentMethodStreams?.[type]?.sweep === undefined) { say(`${component}: revision ${revision} has no pool inbox of this provider's; its pool inboxes not moved`); return }
    const names = Array.from({ length: 16 }, (_, n) => `${type}("pool-2-${n}")`)
    const read = (name) => rest(`components/${id}/workers/${encodeURIComponent(name)}`).catch(() => undefined)
    const results = await Promise.all(names.map(async (name) => {
      const was = (await read(name))?.componentRevision
      if (was === undefined || Number(was) >= Number(revision)) return "kept"
      const asked = await tryRest(`components/${id}/workers/${encodeURIComponent(name)}/update`, { method: "POST", body: JSON.stringify({ mode: "manual", targetRevision: Number(revision) }) })
      if (!asked.ok) return `${name}: ${asked.why}`
      for (const deadline = t + POOL_BOUND; Date.now() < deadline; await sleep(100)) {
        stopIfSignalled()
        const m = await read(name)
        if (Number(m?.componentRevision) === Number(revision)) return "moved"
        const failed = (m?.updates ?? []).find((u) => /fail/i.test(u.type) && Number(u.targetRevision) === Number(revision) && Date.parse(u.timestamp) >= t)
        if (failed !== undefined) return `${name}: its update failed (${String(failed.details ?? "").split("\n")[0].slice(0, 120)})`
      }
      return `${name}: not on ${revision} within ${POOL_BOUND} ms`
    }))
    const moved = results.filter((r) => r === "moved").length, wrong = results.filter((r) => r !== "moved" && r !== "kept")
    say(`${component}: ${moved} pool inboxes moved to revision ${revision} in ${Date.now() - t} ms${wrong.length > 0 ? `; not moved: ${wrong.join("; ")}` : ""}`)
  }
  /** Each component's Shem mover type in a deployment (a durable agent type whose description says so: the deploy's
   *  loader since ticket 102, or, in a deployment of earlier code, the request path's mover, of the same name). */
  const moverTypes = async (env, d) => new Map((await rest(`envs/${env}/deployments/${d}/agent-types`)).values
    .filter((t) => t.agentType.mode === "Durable" && /^(Loads a Shem component's revision for a deploy|Moves a Shem actor's agent)/.test(t.agentType.description))
    .map((t) => [t.implementedBy.componentName, t.agentType.type_name]))
  const componentsOf = async (env, d) => new Map((await rest(`envs/${env}/deployments/${d}/components`)).values.map((c) => [c.componentName, { revision: c.revision, id: c.id }]))

  const started = Date.now()
  // (ticket 108: the application built first, with Golem's check, which on Golem 1.6.5 may move its Golem Effect SDK to
  // another version and install it; the deploy then refuses an SDK this Shem does not support, before anything is
  // uploaded. Shem does not skip Golem's check on the user's behalf: the user may want its other changes)
  {
    const built = await golem(["build", "-Y", ...args.filter((a) => a !== "--force-build")], { bound: LOAD_BOUND, inherit: true })
    if (signalled !== undefined) { errLine(`shem-golem deploy: stopped by ${signalled}, before deploying`); return ended(130, "stopped", `stopped by ${signalled}, before deploying`) }
    if (built.status !== 0) {
      const said = cliSaid(built)
      const why = golemSaid.didNotStart ?? didNotStart(said)
      if (why !== undefined) { errLine(`shem-golem deploy: ${DID_NOT_START}: ${why}`); return ended(3, "did-not-start", `${DID_NOT_START}: ${why}`) }
      const kind = golemSaid.unreachable || UNREACHABLE.test(said) ? "unreachable" : golemSaid.unauthorized || UNAUTHORIZED.test(said) ? "unauthorized" : "failed"
      errLine(`shem-golem deploy: failed: golem build exited with ${built.status}`)
      return ended(kind === "unreachable" ? 3 : kind === "unauthorized" ? 4 : 1, kind, `failed: golem build exited with ${built.status}`)
    }
    const sdk = installedSdk(cwd)
    if (sdk !== undefined && !SUPPORTED_SDK.includes(sdk)) {
      const message = `the build left @golemcloud/effect-golem ${sdk} installed, and this Shem supports ${SUPPORTED_SDK.join(", ")}: set "@golemcloud/effect-golem": "${SUPPORTED_SDK[0]}" in package.json and run npm install, or update shem-golem to one that supports ${sdk}; nothing deployed`
      errLine(`shem-golem deploy: ${message}`)
      return ended(2, "unsupported-sdk", message)
    }
  }
  // (the environment and its current deployment, before the deploy)
  let env, before
  try {
    const listed = await golem(["component", "list", ...where, "--format", "json"])
    stopIfSignalled()
    env = json(listed.stdout).components?.[0]?.environmentId
    if (env !== undefined) before = (await rest(`envs/${env}`)).currentDeployment?.deploymentRevision
  } catch (e) {
    if (e instanceof Stopped) { errLine(`shem-golem deploy: ${e.message}, before deploying`); return ended(130, "stopped", `${e.message}, before deploying`) }
    say(`no switching back (${String(e?.message ?? e).split("\n")[0]}): the new code loads after traffic switches to it`)
  }

  // 0. `golem deploy` talks to Golem's REST API through a proxy of this script's (`GOLEM_BUILTIN_LOCAL_URL`, the CLI's
  // local server's URL; another server's environment does not use it, and goes to step 1). The deploy uploads each
  // component's new revision to the environment's staging area, and then asks Golem to make the staged revisions a
  // deployment, current at once (`POST /v1/envs/{env}/deployments`). The proxy holds that last call while each changed
  // component's staged revision is loaded by a throwaway mover updated to it, and only then sends it on: the deployment
  // becomes current with its code loaded, and no agent, a router's included, is ever made on a revision not yet loaded.
  // Before, a request in the few milliseconds between the deploy's switch and this script's switch back got a router on
  // the new revision, which waited for its load (20.2 s, a test run on main, 2026-12-12: README, Deploy). If a staged
  // revision cannot be loaded so, the call is sent on anyway, and step 1 switches back and loads it as before.
  let preloaded = false, preloading = false
  const staged = new Set()
  /** Each component's revision a held deploy was found to make current: its staged one, loaded, or its current one. */
  const expected = new Map()
  const preload = async (envId) => {
    if (before === undefined || envId !== env) return
    preloading = true
    const [current, stagedNow, oldMovers] = await Promise.all([componentsOf(env, before), rest(`envs/${env}/components`), moverTypes(env, before)])
    for (const c of stagedNow.values) expected.set(c.componentName, c.revision)
    const changed = stagedNow.values.filter((c) => current.get(c.componentName)?.revision !== c.revision)
    for (const c of changed) {
      stopIfSignalled()
      const type = oldMovers.get(c.componentName)
      // (the staged revision's own mover type: in its metadata)
      const meta = await rest(`components/${c.id}/revisions/${c.revision}`)
      if (type === undefined || meta?.metadata?.agentMethodStreams?.[type] === undefined) { say(`${c.componentName}: no Shem mover on both revisions; not loaded before the deployment`); return }
      const r = await loadWithMover(c.componentName, c.id, type, c.revision)
      if (!r.loaded) { say(`${c.componentName}: staged revision ${c.revision} not loaded by its mover (${r.shown})`); return }
      staged.add(c.componentName)
      say(`${c.componentName}: revision ${c.revision} loaded in ${r.ms} ms, before its deployment`)
    }
    for (const c of changed) await movePool(c.componentName, c.id, oldMovers.get(c.componentName), c.revision)
    preloaded = true
  }
  // (the proxy sends the CLI's calls where the CLI would have: its local server, by default the local server's URL)
  const cliTarget = (baseEnv.GOLEM_BUILTIN_LOCAL_URL ?? "http://localhost:9881").replace(/\/+$/, "")
  /** The proxy's calls under way: each sent on to Golem, if it was, and answered, or cut off at `LOAD_BOUND`. */
  const forwarding = new Set()
  const proxy = await new Promise((resolve) => {
    const server = createServer((req, res) => {
      const chunks = []
      req.on("data", (c) => chunks.push(c))
      req.on("end", () => {
        const job = forward1()
        forwarding.add(job)
        job.finally(() => forwarding.delete(job))
      })
      const forward1 = async () => {
        try {
          const deploying = req.method === "POST" && /^\/v1\/envs\/([^/]+)\/deployments$/.exec(req.url ?? "")
          if (deploying) {
            try { await preload(deploying[1]) }
            catch (e) {
              if (e instanceof Stopped) { res.writeHead(503, { "content-type": "text/plain" }).end(`shem-golem deploy: ${e.message}`); return }
              say(`not loaded before the deployment (${String(e?.message ?? e).split("\n")[0]}): switching back after it instead`)
            }
            preloading = false
          }
          const headers = { ...req.headers }
          // (hop-by-hop headers dropped: fetch sets its own, and refuses some)
          for (const h of ["host", "content-length", "connection", "transfer-encoding", "expect", "keep-alive", "upgrade", "te", "trailer", "proxy-connection"]) delete headers[h]
          const body = chunks.length === 0 || req.method === "GET" || req.method === "HEAD" ? undefined : Buffer.concat(chunks)
          const r = await fetch(`${cliTarget}${req.url}`, { method: req.method, headers, body, signal: AbortSignal.timeout(LOAD_BOUND) })
          const out = Buffer.from(await r.arrayBuffer())
          const back = {}
          r.headers.forEach((v, k) => { if (!["content-encoding", "content-length", "transfer-encoding", "connection"].includes(k)) back[k] = v })
          res.writeHead(r.status, back).end(out)
        } catch (e) {
          if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" })
          res.end(`shem-golem deploy proxy: ${String(e?.message ?? e)}${e?.cause ? ` (${String(e.cause?.message ?? e.cause)})` : ""}`)
        }
      }
    })
    server.listen(0, "127.0.0.1", () => resolve(server))
  })
  const proxyUrl = `http://127.0.0.1:${proxy.address().port}`

  // 1. the deploy, watched: switched back the moment it becomes current, unless its revisions were loaded before it
  // (its calls bounded by this script's bounds: the CLI's own, 60 s for an answer, would cut off the held call)
  let after, window
  const deployed = golem(["deploy", "-Y", ...args], { bound: LOAD_BOUND, inherit: true,
    env: { GOLEM_BUILTIN_LOCAL_URL: proxyUrl, GOLEM_HTTP_TIMEOUT: "PT11M", GOLEM_HTTP_READ_TIMEOUT: "PT11M" } })
  let done = false
  deployed.then(() => { done = true })
  let watchError
  if (before !== undefined) {
    try {
      for (;;) {
        const last = done
        const current = (await rest(`envs/${env}`)).currentDeployment
        // (the deployment made current checked to hold the revisions loaded: any other is switched back from, as below)
        if (current.deploymentRevision !== before && preloaded) {
          const made = await componentsOf(env, current.deploymentRevision)
          const unloaded = [...made].filter(([name, { revision }]) => expected.get(name) !== revision)
          if (unloaded.length === 0) {
            say(`deployment ${current.deploymentRevision} is current, its new revisions loaded before it`)
            result.deployment = current.deploymentRevision
            result.held = true
            break
          }
          say(`deployment ${current.deploymentRevision} is current with revisions not loaded before it (${unloaded.map(([n, { revision }]) => `${n} ${revision}`).join(", ")})`)
          preloaded = false
          for (const name of staged) staged.delete(name)
        }
        if (current.deploymentRevision !== before) {
          const seen = Date.now()
          after = current.deploymentRevision
          await rest(`envs/${env}/current-deployment`, { method: "PUT", body: JSON.stringify({ currentRevision: current.revision, deploymentRevision: before }) })
          window = Date.now() - seen
          result.window = window
          say(`switched back to deployment ${before} ${window} ms after deployment ${after} became current`)
          break
        }
        // (a signal before the deploy made a deployment current: the watch stops, and `golem deploy` is stopped; a held
        // call the proxy had already sent on can still make one current, so every way out after a signal reads the
        // current deployment again once the proxy's calls have their answers, and says which it is, `sayCurrent`)
        if (last || signalled !== undefined) break
        // (while a held deploy loads its revisions, nothing can become current: looked at less often)
        await sleep(preloading ? 250 : 5)
      }
    } catch (e) { watchError = e }   // (the deploy goes on: waited for below, then switched forward if it was switched back)
  }
  const { status: code, timedOut: deployTimedOut } = await deployed
  proxy.close()
  // (a call `golem deploy` sent through the proxy goes on after the CLI is stopped: its answer awaited, at most
  // `LOAD_BOUND`, so that nothing this script started can change the current deployment after it has said which it is)
  await Promise.allSettled([...forwarding])

  /** Switch forward to the new deployment, if it was switched back: three tries; `true` once it is current. */
  let switchedBack = after !== undefined
  const forward = async () => {
    if (!switchedBack) return true
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const t = Date.now()
        await switchTo(env, after)
        switchedBack = false
        result.deployment = after
        say(`switched to deployment ${after} in ${Date.now() - t} ms`)
        return true
      } catch (e) {
        say(`switching to deployment ${after} failed (try ${attempt} of 3): ${String(e?.message ?? e).split("\n")[0]}`)
        // (not cut short by a signal: the switch forward is what a signal waits for)
        if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 2000))
      }
    }
    stayBack()
    return false
  }
  /** Says that the earlier deployment is still current, and the command that switches forward: `false`. */
  const stayBack = () => {
    result.forward = `golem deploy --revision ${after} -Y ${where.join(" ")}`.trim()
    result.deployment = before
    errLine(`shem-golem deploy: deployment ${before} is still current: switch to the new one with golem deploy --revision ${after} -Y ${where.join(" ")}`)
    return false
  }
  /** The deployment current now, for the result, when the deploy has not said it (a first deploy, or one that failed
   *  after the switch forward). */
  const knowCurrent = async () => {
    if (result.deployment !== null || env === undefined) return
    try { result.deployment = (await rest(`envs/${env}`)).currentDeployment?.deploymentRevision ?? null } catch { /* not known */ }
  }
  /** Says which deployment is current, read again (every way out after a signal or a failure: the fifth audit found a
   *  signal at the moment the held call was sent on leaving a deployment current that nothing read or said), and
   *  whether its new revisions were loaded before it. */
  const sayCurrent = async () => {
    if (env === undefined || before === undefined) return
    try {
      const now = (await rest(`envs/${env}`)).currentDeployment?.deploymentRevision
      if (now === before) return say(`deployment ${before}, the one before the deploy, is still the current one`)
      const [made, old] = await Promise.all([componentsOf(env, now), componentsOf(env, before)])
      const unloaded = [...made].filter(([name, { revision }]) => old.get(name)?.revision !== revision && !loadedEarly.has(name) && !(staged.has(name) && expected.get(name) === revision))
      say(`deployment ${now} is current${unloaded.length === 0 ? ", its new revisions loaded before it" : ` with revisions not loaded before it (${unloaded.map(([n, { revision }]) => `${n} ${revision}`).join(", ")})`}`)
    } catch (e) { errLine(`shem-golem deploy: which deployment is current could not be read: ${String(e?.message ?? e).split("\n")[0]}`) }
  }
  /** Deletes the throwaway movers, after the switch forward. */
  const deleteMovers = async () => {
    for (const mover of [...movers]) {
      try {
        const r = await fetch(`${api}/v1/components/${mover.component}/workers/${encodeURIComponent(mover.name)}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(REST_BOUND) })
        if (r.ok || r.status === 404) { movers.splice(movers.indexOf(mover), 1); continue }
        errLine(`shem-golem deploy: could not delete the throwaway agent ${mover.name}: ${r.status} ${(await r.text()).slice(0, 300)}`)
      } catch (e) { errLine(`shem-golem deploy: could not delete the throwaway agent ${mover.name}: ${String(e?.message ?? e)}`) }
    }
    return movers.length === 0
  }

  // 2. each changed component's new revision loaded by a throwaway mover updated to it, while the old deployment serves
  const loadedEarly = new Set(staged)
  let failure
  try {
    if (watchError !== undefined) throw watchError
    stopIfSignalled()
    if (deployTimedOut) throw new Error(`golem deploy did not end within ${LOAD_BOUND} ms`)
    if (code !== 0 && golemSaid.didNotStart !== undefined) throw new DidNotStart(golemSaid.didNotStart)
    if (code !== 0) throw new Error(`golem deploy exited with ${code}`)
    if (after !== undefined) {
      const [oldRevisions, newRevisions, oldMovers, newMovers] = await Promise.all([componentsOf(env, before), componentsOf(env, after), moverTypes(env, before), moverTypes(env, after)])
      for (const [component, { revision, id }] of newRevisions) {
        stopIfSignalled()
        if (oldRevisions.get(component)?.revision === revision) { loadedEarly.add(component); continue }
        const type = oldMovers.get(component)
        if (type === undefined || newMovers.get(component) !== type) { say(`${component}: no Shem mover on both revisions; loaded after the switch`); continue }
        const r = await loadWithMover(component, id, type, revision)
        if (r.loaded) { loadedEarly.add(component); say(`${component}: revision ${revision} loaded in ${r.ms} ms, before the switch`) }
        else if (r.didNotStart !== undefined) throw new DidNotStart(r.didNotStart)
        else say(`${component}: revision ${revision} not loaded by its mover (${r.shown}); loaded after the switch`)
      }
      for (const [component, { revision, id }] of newRevisions)
        if (loadedEarly.has(component) && !staged.has(component) && oldRevisions.get(component)?.revision !== revision) await movePool(component, id, oldMovers.get(component), revision)
      stopIfSignalled()
    }
  } catch (e) { failure = e }
  finally {
    // (every way out from here: traffic switched forward first, then the throwaway movers deleted; but not forward to a
    // deployment whose application did not start: the earlier one stays current, and the command that switches forward is
    // said)
    const forwarded = failure instanceof DidNotStart && switchedBack ? stayBack() : await forward()
    const moverGone = await deleteMovers()
    const unsure = movers.length === 0 ? allMovers.filter((m) => m.unsure) : []
    if (failure !== undefined || !moverGone || !forwarded || unsure.length > 0) {
      if (!moverGone) errLine(`shem-golem deploy: the throwaway agents ${movers.map((m) => m.name).join(", ")} are left`)
      if (unsure.length > 0) errLine(`shem-golem deploy: the creation of ${unsure.map((m) => m.name).join(", ")} had no answer within its bound: deleted, but Golem may still make it`)
      await sayCurrent()
      const why = failure instanceof Stopped ? failure.message : failure instanceof DidNotStart ? `${DID_NOT_START}: ${failure.message}` : `failed: ${String(failure?.message ?? failure).split("\n")[0]}`
      if (failure !== undefined) errLine(`shem-golem deploy: ${why}`)
      if (failure instanceof Stopped) return ended(130, "stopped", why)
      if (failure instanceof DidNotStart) return ended(3, "did-not-start", why)
      if (failure === undefined) return ended(1, "failed", !forwarded ? "the earlier deployment is still current" : !moverGone ? "throwaway agents are left" : "a throwaway agent may still be made")
      if (code !== 0 && golemSaid.unreachable) return ended(3, "unreachable", why)
      if (code !== 0 && golemSaid.unauthorized) return ended(4, "unauthorized", why)
      return ended(code !== 0 ? code : 1, "failed", why)
    }
  }

  // 4. each component's reaper answers with the deployed revision (and loads it, if step 2 did not)
  const DEADLINE = Date.now() + LOAD_BOUND
  try {
    const listed = await golem(["agent-type", "list", ...where, "--format", "json"])
    stopIfSignalled()
    if (listed.status !== 0) throw new Error(`listing agent types failed: ${listed.stderr}`)
    // (each component's Shem reaper: an ephemeral agent type with `reap`. Its `revision` answers its component's revision;
    // an earlier provider's reaper has none, and is invoked with `reap` of no agents, which deletes only itself)
    const reapers = new Map()
    for (const t of json(listed.stdout).agentTypes ?? []) {
      const names = new Set((t.agentType.methods ?? []).map((m) => m.name))
      if (t.agentType.mode === "Ephemeral" && names.has("reap"))
        reapers.set(t.implementedBy.componentName, { type: t.agentType.type_name, revision: String(t.implementedBy.componentRevision), probe: names.has("revision"), pool: names.has("pool") })
    }
    if (reapers.size === 0) throw new Error("no component has a Shem reaper to load it with")
    // (each component's load, retried while it lasts: a call cut off by a timeout of the CLI's or the server's is tried
    // again, and each retry waits for the same load; at most `LOAD_BOUND` in all)
    const load = async (component, { type, revision, probe }) => {
      for (;;) {
        stopIfSignalled()
        const t = Date.now()
        // (`--no-stream` for `revision`, as for `pool` below: the CLI's live stream of the reaper's output, a phantom that
        // Golem reported not found (not made yet, or deleted, as it deletes itself once it has answered), reconnected
        // without pause until the CLI was stopped at its bound: up to 4,463 connections a minute in a busy run of
        // 2026-12-14, which held every other request to that server, the deploy's own included, past the deploy check's 4
        // minutes. The result is printed without the stream. An earlier provider's reaper, which has no `revision`, is
        // still read from the stream's end marker)
        const r = await golem(["agent", "invoke", ...where, ...(probe ? ["--no-stream"] : []), "--format", "json", `${type}()`, ...(probe ? ["revision"] : ["reap", "[]", "0"])], { bound: Math.max(1000, DEADLINE - Date.now()) })
        stopIfSignalled()
        let answered
        try {
          // (a new agent runs its component's current revision, so a `reap` that finished says it is loaded: the CLI then
          // fails to fetch its result, as the reaper has deleted itself)
          answered = probe
            ? json(r.stdout.split("\n").filter((l) => l.includes('"agent.invoke"')).pop() ?? "").resultJson?.value?.value
            : r.stdout.includes('"kind":"invocation-finished"') ? revision : undefined
        } catch { answered = undefined }
        // (its component's initialization failed: no load to wait for)
        const notStarted = didNotStart(r.stdout) ?? didNotStart(r.stderr)
        if (answered !== revision && notStarted !== undefined) throw new DidNotStart(`${component}: ${notStarted}`)
        if (answered === revision) {
          const known = result.components.find((c) => c.name === component)
          if (known === undefined) result.components.push({ name: component, revision: Number(revision) }); else known.revision = Number(revision)
        }
        if (answered === revision) return `${component}: revision ${revision} answered in ${Date.now() - t} ms${loadedEarly.has(component) ? "" : " (loaded after the switch)"}`
        if (Date.now() > DEADLINE) throw new Error(`${component}: revision ${revision} not loaded in ${LOAD_BOUND} ms (last answer: ${answered ?? cliSaid(r)})`)
        await sleep(1000)
      }
    }
    // (one at a time: a load waits for the lock any other holds)
    for (const [component, reaper] of reapers) say(await load(component, reaper))
    // each component's pool made (those not made yet: a router component's inboxes and watchers, and every component's
    // senders), now, after the deploy, so that none is made on a request's path during the next one, when Golem holds
    // every agent's creation (README, Deploy)
    for (const [component, { type, pool }] of reapers) {
      if (!pool) continue
      stopIfSignalled()
      const r = await golem(["agent", "invoke", ...where, "--no-stream", "--format", "json", `${type}()`, "pool"], { bound: Math.max(1000, DEADLINE - Date.now()) })
      let made
      try { made = json(r.stdout.split("\n").filter((l) => l.includes('"agent.invoke"')).pop() ?? "").resultJson?.value?.value } catch { made = undefined }
      if (made === undefined) throw new Error(`${component}: its pool of agents was not made: ${cliSaid(r)}`)
      if (made > 0) say(`${component}: its pool of ${made} slots is there`)
    }
    // 5. each component's Shem agents moved to its new revision (ticket 13)
    // (a first deploy has no environment before it: read now, though it has no agents to move yet)
    if (env === undefined && !skipAgentUpdates) env = json((await golem(["component", "list", ...where, "--format", "json"])).stdout).components?.[0]?.environmentId
    if (skipAgentUpdates) say("agent updates skipped (--skip-agent-updates): every Shem agent stays on its revision until something moves it")
    else if (env === undefined) throw new Error("agents not moved: no environment to read the deployment from")
    else {
      const current = (await rest(`envs/${env}`)).currentDeployment?.deploymentRevision
      const types = new Map()
      for (const t of json(listed.stdout).agentTypes ?? []) {
        const c = t.implementedBy.componentName
        types.set(c, [...(types.get(c) ?? []), t.agentType])
      }
      const components = current === undefined ? [] : [...(await componentsOf(env, current))].map(([name, { revision, id }]) => ({ name, id, revision, types: types.get(name) ?? [] }))
      const moved = await updateAgents({ rest, say, err: errLine, components, sleep })
      result.agents.moved = moved.moved
      result.agents.failed = moved.failed
      if (!moved.clean) throw new AgentsLeft("some agents were not moved to the new code (above)")
    }
  } catch (e) {
    const why = e instanceof Stopped ? `${e.message}, after the switch forward` : e instanceof DidNotStart ? `${DID_NOT_START}: ${e.message}` : e.message
    errLine(`shem-golem deploy: ${why}`)
    await knowCurrent()
    return e instanceof Stopped ? ended(130, "stopped", why) : e instanceof DidNotStart ? ended(3, "did-not-start", why) : ended(1, e instanceof AgentsLeft ? "agents-left" : "failed", why)
  }
  say(`deployed and loaded in ${Date.now() - started} ms`)
  await knowCurrent()
  return ended(0)
}
