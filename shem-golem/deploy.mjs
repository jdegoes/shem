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
//      revision is loaded: a throwaway agent of the component's Shem log (`ShemLog("shem-golem-deploy-<t>")`, a
//      durable agent type every Shem host has, its name its only field) is made on the current revision and updated
//      to the staged one, which loads its code. Then the call goes on, and the deployment becomes current with its code loaded;
//   1. otherwise (another server's environment, whose CLI calls do not go through the proxy, or a staged revision that
//      could not be loaded so), the moment the environment's current deployment changes, switches it back to the one
//      before (Golem's rollback: it loads nothing, and takes milliseconds);
//   2. then loads each component's new revision while the old deployment serves traffic, by a throwaway loader too;
//   3. switches forward to the new deployment, which loads nothing either, and then deletes the throwaway loaders; and
//   4. invokes `revision` on a new phantom of each component's `ShemReaper` and returns once each answers with the
//      deployed revision; and invokes `pool` on another, which makes the component's senders and moves them to that
//      revision. These phantoms are the deploy's alone: no runtime code makes one (scripts/q-gate.mjs, rule 5); and
//   5. moves each component's Shem agents (actors, function workers and Shem's helpers) to the new revision, each by
//      a manual update from its snapshot (decision 669), so the new code runs them (ticket 13): update-agents.mjs, which says how, and reports any update Golem refused or failed (the
//      agent stays on its old code and serves on it, decision 509; the deploy then ends "agents-left", exit 1,
//      decision 508). `skipAgentUpdates` (the wrapper's `--skip-agent-updates`, not passed to `golem
//      deploy`, or `SHEM_GOLEM_SKIP_AGENT_UPDATES=1`; `SHEM_GOLEM_KEEP_AGENTS=1`, its earlier name, too) skips the step:
//      the agents stay on their revisions, serving on their old code, and the deploy says so.
// Before step 0, decision 670's gate: a deploy across a change of Shem's protocol (a reaper's typed `gate` answering
// another protocol, none, or a `moved` not this build's) shuts the gate, the environment secret `shemDeploy`
// (dist/deploy-gate.js), with a lease it renews while it runs, and drains: two looks `DRAIN_QUIET` apart that find
// nothing in flight, within `--drain-bound` (`DRAIN_BOUND`); unfinished, it names what is in flight, lifts the gate and
// ends "drain-unfinished" (exit 1), nothing deployed. Once step 5 has moved the agents, the gate is lifted with
// `{ moved }`, this build's protocol. Any other deploy writes the gate open. Before anything, a manifest that gives the
// environment no default for that secret is refused ("gate-default-missing", exit 2): every Shem agent requires it.
// With step 0, no request ever gets an agent on a revision not yet loaded. With step 1, a request that comes between the
// deploy's switch and the switch back (`window`, printed, a few milliseconds) gets a router on the new revision, which
// waits for the load (20.2 s, once, on the main server). Any request that makes a new agent (every one through Shem's
// router) can also wait while the server compiles the upload or loads a revision, once its executor's component cache
// is full: Golem's own hold (README, Deploy), which this script cannot avoid. With no earlier deployment, or a
// component without a Shem log on both revisions (an earlier provider's), or no access to Golem's REST API
// (`SHEM_GOLEM_API_URL` and `SHEM_GOLEM_API_TOKEN`, by default the local server's), that component is loaded at step 4
// instead, after traffic has switched to it.
// Every step is bounded: each REST call by `REST_BOUND`, each `golem` command by `GOLEM_BOUND`, `golem deploy` (step 0's
// loads within it) and the loads of step 2 by `LOAD_BOUND` each, step 4 by `LOAD_BOUND` in all. SIGINT, SIGTERM and
// SIGHUP (the wrapper's; in process, `signal` aborted, its reason the signal's name) are acted on at once: the `golem`
// command running then is stopped (SIGTERM), a wait is cut short, and the deploy ends with 130; but a REST call already sent is let finish (each bounded by `REST_BOUND`, the proxy's by `LOAD_BOUND`), so
// that nothing it started changes anything after it has said where things are: a loader being made is made, then
// deleted with the others, and a held call already sent on is answered. A signal during step 0 before the held call is
// sent on leaves the earlier deployment current (the call is refused). Once it has switched back, every way out (a
// failure, a bound reached, a signal) switches forward first, then deletes the throwaway loaders (through the REST API,
// each call bounded by `REST_BOUND`). The switch forward is tried three times; if Golem's REST API still refuses it, the
// script says which deployment to switch to (`golem deploy --revision <n>`) and exits non-zero. Every way out after a
// signal or a failure then reads the current deployment again and says which it is, and whether its new revisions were
// loaded before it. SIGKILL cannot be handled.
//
// The application did not start (exit 3): a component whose initialization fails (`hostApp` marks its error with
// `DID_NOT_START`, which Golem passes on in the error of an agent's creation or invocation, or of the build) is not
// waited for: its loader's creation or its reaper's answer says so, and the deploy ends there. If it had switched back,
// the earlier deployment stays current (the new one never served), and it says the `golem deploy --revision` that
// switches forward.
import { spawn } from "node:child_process"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { createServer } from "node:http"
import { dirname as parentOf, isAbsolute, join } from "node:path"
import { answerKind, updateAgents } from "./update-agents.mjs"
import { deployServer } from "./scripts/deploy-server.mjs"
import { SDK } from "./generate.mjs"

/** The Golem Effect SDK versions this Shem supports: the one it is built and tested with (this package's; ticket 108,
 *  decision 515). Golem 1.6.5's build moves a project's SDK to the one it ships with; the deploy refuses another. */
export const SUPPORTED_SDK = [SDK]
/** The Golem Effect SDK installed for the application in `cwd`: its version from the nearest
 *  node_modules/@golemcloud/effect-golem/package.json at or above `cwd`, or undefined (none installed). */
export const installedSdk = (cwd) => {
  for (let dir = cwd; ; dir = parentOf(dir)) {
    const file = join(dir, "node_modules", "@golemcloud", "effect-golem", "package.json")
    if (existsSync(file)) { try { return String(JSON.parse(readFileSync(file, "utf8")).version) } catch { return undefined } }
    if (parentOf(dir) === dir) return undefined
  }
}
// (the envelope of Shem's methods, decision 566, read from the package's built JavaScript: wire-envelope.mjs)
import { answerOf, envelope, PROTOCOL } from "./wire-envelope.mjs"
// (decision 670's gate, its shape shared with the agents that read it: dist/deploy-gate.js, src/deploy-gate.ts built)
import { DEPLOY_SECRET, gateText } from "./dist/deploy-gate.js"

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
/** Decision 670's drain: how long the work in flight may take to end once the gate is shut (`--drain-bound <s>`, the
 *  deploy's own flag, not passed to `golem deploy`); callers get 503 `Deploying` for up to this, and the move's time. */
export const DRAIN_BOUND = 120_000
/** How far apart the drain's two quiet looks must be: past Golem's scheduler round (2 s, `refresh_interval`,
 *  golem-worker-executor/src/services/golem_config/runtime.rs:560, v1.6.5), within which a scheduled invocation due
 *  becomes pending, and past the slowest the gate's secret took to reach a reader in the probe (400 ms under load).
 *  Measured, not guaranteed: Golem bounds neither the secret's reach (src/shem-golem.ts, `readGate`) nor its round. */
export const DRAIN_QUIET = 3_000
/** The gate's lease, renewed every third of it while the deploy runs: a deploy that dies stops gating once it ends. */
export const GATE_LEASE = 60_000
/** The line golem.yaml needs, under `secretDefaults:` for an environment, for decision 670's gate. */
export const gateDefaultLine = (env) => `secretDefaults:\n  ${env}:\n    ${DEPLOY_SECRET}: "{}"`
/** The environment `where` (whereOf's flags) selects, by name: `-E <name>`, `-C` cloud, otherwise local. */
export const environmentOf = (where) => {
  const e = where.findIndex((a) => a === "-E" || a === "--environment")
  if (e >= 0) return where[e + 1]
  const eq = where.find((a) => a.startsWith("--environment=") || a.startsWith("-E="))
  if (eq !== undefined) return eq.slice(eq.indexOf("=") + 1)
  return where.some((a) => a === "-C" || a === "--cloud") ? "cloud" : "local"
}
/** The environments a manifest and the files it includes (`includes:`, each a file name or a `*` pattern in its
 *  directory) give a default of the gate's secret to (`secretDefaults: <env>: shemDeploy:`): read line by line, as the
 *  card check reads golem.yaml. */
export const gateDefaultsOf = (manifest) => {
  const envs = new Set(), seen = new Set()
  const read = (file) => {
    if (seen.has(file) || !existsSync(file)) return
    seen.add(file)
    const lines = readFileSync(file, "utf8").split("\n")
    let top, env
    for (const l of lines) {
      if (/^\S/.test(l)) { top = /^([\w-]+):/.exec(l)?.[1]; env = undefined; continue }
      if (top === "includes") {
        const m = /^\s+-\s+["']?([^"'#]+?)["']?\s*$/.exec(l)
        if (m === null) continue
        const dir = parentOf(file), pattern = m[1]
        if (!pattern.includes("*")) { read(join(dir, pattern)); continue }
        const re = new RegExp(`^${pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*")}$`)
        for (const f of existsSync(dir) ? readdirSync(dir) : []) if (re.test(f)) read(join(dir, f))
      }
      if (top !== "secretDefaults") continue
      const e = /^ {2}([\w-]+):\s*$/.exec(l)
      if (e) { env = e[1]; continue }
      if (env !== undefined && new RegExp(`^ {4}${DEPLOY_SECRET}:\\s*\\S`).test(l)) envs.add(env)
    }
  }
  read(manifest)
  return envs
}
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
 * The current deployment of the environment `args` select, with its version label (ticket 558), read as
 * `currentDeployment` reads it: `{ environment, deployment, version }`, `version` the label Golem keeps with it
 * (`deploymentVersion`), undefined when the environment has no deployment or it has none. Rejects with a HistoryError.
 */
export const currentVersion = async ({ args = [], env = process.env, cwd = process.cwd() } = {}) => {
  const { environment, get } = await historyOf({ args, env, cwd })
  const current = (await get(`envs/${environment}`))?.currentDeployment
  const deployment = current?.deploymentRevision, version = current?.deploymentVersion
  return { environment, deployment: typeof deployment === "number" ? deployment : undefined, version: typeof version === "string" && version !== "" ? version : undefined }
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
  // (`inspect` is enveloped, decision 566: an agent on code of another protocol refuses it by name, decision 516, and
  // is named in `unknown` with that refusal)
  const ask = (a) => cliRun(["agent", "invoke", ...args, "--no-stream", "--format", "json", a.agent, "inspect", ...envelope({})], { cwd, env })
  const queue = [...actors]
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, async () => {
    for (let a; (a = queue.shift()) !== undefined;) {
      const r = await ask(a)
      let text
      let refused
      try { text = answerOf(json(r.stdout.split("\n").filter((l) => l.includes('"agent.invoke"')).pop() ?? "").resultJson?.value) } catch (e) { text = undefined; refused = String(e?.message ?? e) }
      if (r.status !== 0 || typeof text !== "string") { unknown.push({ ...a, reason: refused ?? (cliSaid(r).slice(0, 300) || `golem agent invoke exited ${r.status}`) }); continue }
      let inspected
      try { inspected = JSON.parse(text) } catch { inspected = undefined }
      if (inspected !== null && inspected !== undefined && inspected.readable === false)
        undecodable.push({ ...a, actor: String(inspected.actor), key: String(inspected.key), reason: String(inspected.reason ?? "its state does not decode") })
    }
  }))
  return { undecodable, unknown }
}

/** The description an actor's `deliver` carried before the actor tag (decision 672): code that has it gives the move
 *  no owner for its wakers. */
const PRE_TAG_DELIVER = "Deliver one Shem wire"
/** The `moved` of the gate's secret text (decision 670), or undefined. */
const movedOf = (text) => { try { const m = JSON.parse(text)?.moved; return typeof m === "number" ? m : undefined } catch { return undefined } }
/** The gate's `kept` of its secret text (decision 677): by component id, the revisions of the agents the last move
 *  left off its target; `{}` when it has none or it does not parse. */
const keptOf = (text) => {
  try {
    const k = JSON.parse(text)?.kept
    return k !== null && typeof k === "object" && !Array.isArray(k) ? Object.fromEntries(Object.entries(k).filter(([, r]) => Array.isArray(r) && r.every(Number.isInteger))) : {}
  } catch { return {} }
}
/** `kept` of a move's agents left off its target (`updateAgents`' `behind`): by component id, their revisions. */
const keptFrom = (behind) => {
  const k = {}
  for (const b of behind) k[b.component] = [...new Set([...(k[b.component] ?? []), b.revision])].sort((x, y) => x - y)
  return k
}
/** A lift's fields: `moved`, when known, and `kept`, when it lists any (decision 677). */
const liftFields = (moved, kept) => ({ ...(moved === undefined ? {} : { moved }), ...(kept !== undefined && Object.keys(kept).length > 0 ? { kept } : {}) })
/** The record of the gate's secret text (decision 674): each deployment's Shem protocol, `{ "<revision>": protocol }`,
 *  as deployed by this library; `{}` when it has none or it does not parse. */
const recordOf = (text) => {
  try {
    const d = JSON.parse(text)?.deployments
    return d !== null && typeof d === "object" && !Array.isArray(d) ? Object.fromEntries(Object.entries(d).filter(([r, p]) => /^\d+$/.test(r) && Number.isInteger(p))) : {}
  } catch { return {} }
}
/**
 * Decision 670's gate, the deploy's and the rollback's alike (decision 674): its tools for one environment, over `golem`
 * (a command, `(args) => Promise<{ status, stdout, stderr }>`) and `rest` (a REST call, `(path, init) => Promise<JSON>`),
 * `where` selecting the environment, run in `cwd` with `env`.
 * - `write(text)`: the secret written;
 * - `now()`: what the current deployment says of the gate, each component's reaper's `{ protocol, text }`;
 * - `inFlight(components)`: the agents in flight, for the drain;
 * - `kept(environment, record)`: `record` pruned to the deployments Golem still lists (unpruned when the listing
 *   cannot be read).
 */
const gateTools = ({ where, cwd, env, golem, rest }) => {
  /** The gate's secret written (`golem secret create --update-existing`), not stopped by a signal (it is what a signal
   *  waits for), bounded by `REST_BOUND`: whether it was. */
  const write = (text) => new Promise((resolve) => {
    const child = spawn("golem", ["secret", "create", DEPLOY_SECRET, "--type", "string", "--value", text, "--update-existing", ...where], { cwd, env, stdio: ["ignore", "pipe", "pipe"] })
    let said = ""
    child.stdout.on("data", (d) => { said += d })
    child.stderr.on("data", (d) => { said += d })
    const timer = setTimeout(() => child.kill("SIGKILL"), REST_BOUND)
    child.on("error", (e) => { clearTimeout(timer); resolve({ ok: false, said: String(e?.message ?? e) }) })
    child.on("close", (code) => { clearTimeout(timer); resolve({ ok: code === 0, said: said.replace(/\s+/g, " ").trim().slice(-400) }) })
  })
  /** What the current deployment says of the gate: each component's reaper's `gate`, `{ protocol, text }`, or
   *  undefined for one that has none (code from before the gate) or did not answer. */
  const now = async () => {
    const listed = await golem(["agent-type", "list", ...where, "--format", "json"])
    if (listed.status !== 0) return [undefined]
    const reapers = (json(listed.stdout).agentTypes ?? []).filter((t) => t.agentType.mode === "Ephemeral" && (t.agentType.methods ?? []).some((m) => m.name === "reap"))
    const answers = []
    for (const t of reapers) {
      if (!(t.agentType.methods ?? []).some((m) => m.name === "gate")) { answers.push(undefined); continue }
      const r = await golem(["agent", "invoke", ...where, "--no-stream", "--format", "json", `${t.agentType.type_name}()`, "gate"])
      try { answers.push(JSON.parse(answerOf(json(r.stdout.split("\n").filter((l) => l.includes('"agent.invoke"')).pop() ?? "").resultJson?.value))) } catch { answers.push(undefined) }
    }
    return answers
  }
  /** The agents in flight, by component, for the drain: each one Running, but for a waker; each one Suspended or with
   *  invocations pending, but for a waker and a timer agent (`<prefix>Function("timers-<i>")`, whose kept call is put
   *  off by the gate and which starts work only through a worker, counted; Running, it is counted, as it may be between
   *  its gate read and its worker's claim); and each worker claim agent (`<prefix>Inbox("wpool-...")`) with a worker
   *  slot held or releases still to send (its watch, scheduled, may still run): `{ name, why }`.
   *
   *  A waker is never in flight, whatever its status: asleep in its `wake` until a timer's time it is Running (DG13 run
   *  7: two such wakers held the drain to its bound), and it sends nothing while the gate is shut (`whileGated`). One
   *  past its gate read when the gate shut, or with wake-ups queued, may still send its `deliver` or `expire` after the
   *  switch: that is safe, not by the drain's looks but by the hooks. The moved actor or record refuses the old
   *  protocol's wire and arms its timers or expiry again from its own state (`ON_REFUSED`, decision 669), so the
   *  wake-up fires once, on the new code; DG13's mutant `deliver-no-rearm` catches its loss (DL13 cannot force it: the
   *  stand-in golem runs no actor). */
  const inFlight = async (components) => {
    const busy = []
    for (const [component, { id }] of components) {
      for (let cursor; ;) {
        const page = await rest(`components/${id}/workers/find`, { method: "POST", body: JSON.stringify({ count: 200, precise: true, ...(cursor ? { cursor } : {}) }), signal: AbortSignal.timeout(120_000) })
        for (const a of page?.workers ?? []) {
          const name = a.agentId?.agentId ?? "", type = name.slice(0, name.indexOf("("))
          const status = String(a.status ?? ""), pending = Number(a.pendingInvocationCount ?? 0)
          const waker = /Waker$/.test(type), held = waker || (/Function$/.test(type) && /^[^(]*\("timers-\d+"\)$/.test(name))
          if (waker) continue
          if (status === "Running" || (!held && (status === "Suspended" || pending > 0))) busy.push({ name: `${component}: ${name}`, why: `${status}${pending > 0 ? `, ${pending} pending` : ""}` })
          else if (/Inbox$/.test(type) && /^[^(]*\("wpool-[\d-]+"\)$/.test(name)) {
            const r = await golem(["agent", "invoke", ...where, "--no-stream", "--format", "json", name, "workers"])
            let look
            try { look = JSON.parse(answerOf(json(r.stdout.split("\n").filter((l) => l.includes('"agent.invoke"')).pop() ?? "").resultJson?.value)) } catch { look = undefined }
            const slots = look === undefined ? [] : Object.entries(look.workers ?? {}).filter(([, w]) => w?.call !== undefined).map(([i]) => i)
            if (look === undefined) busy.push({ name: `${component}: ${name}`, why: `its worker slots could not be read: ${cliSaid(r).slice(0, 200)}` })
            else if (slots.length > 0 || Number(look.releasing ?? 0) > 0) busy.push({ name: `${component}: ${name}`, why: `worker slots ${slots.join(", ") || "none"} held, ${Number(look.releasing ?? 0)} releases to send` })
          }
        }
        cursor = page?.cursor
        if (!cursor) break
      }
    }
    return busy
  }
  const kept = async (environment, record) => {
    const listed = new Set()
    try {
      for (let cursor, pages = 0; pages < 100; pages++) {
        const page = await rest(`envs/${environment}/deployments${cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`}`)
        for (const d of Array.isArray(page) ? page : page?.values ?? []) listed.add(String(d.revision ?? d.deploymentRevision))
        cursor = Array.isArray(page) ? undefined : page?.cursor ?? page?.nextCursor
        if (cursor === undefined || cursor === null) break
      }
    } catch { return { ...record } }
    return Object.fromEntries(Object.entries(record).filter(([r]) => listed.has(r)))
  }
  return { write, now, inFlight, kept }
}
/**
 * A crossing of Shem's protocol, the deploy's and the rollback's alike (decisions 670 and 674): the gate shut with a
 * lease and `moved: to - 1` (fail closed: a reader of protocol p is admitted only while p <= moved, so the target's
 * readers wait whether or not the lease is renewed), renewed every third of its lease, and the work in flight drained:
 * two looks of `gates.inFlight(components)` finding nothing, `DRAIN_QUIET` apart, within `drainBound`. `to`: the
 * protocol moved to, or undefined when it is not known (a rollback's target with no record): `moved: 0` then, every
 * reader refused. `text(gate)`: the secret's text for a gate (the record added). Resolves to `{ end, failure }`:
 * `failure` `{ code, kind, message }` when the gate could not be shut (1, failed), the drain did not end (1,
 * drain-unfinished) or a signal came (130, stopped); `end(moved)`, called on every way out once the gate is shut,
 * stops its renewal and lifts it to `{ moved }` (none: undefined).
 */
const crossGate = async ({ gates, components, to, text, drainBound, stopped, sleep, say, err, who, ahead }) => {
  const since = Date.now(), shutMoved = to === undefined ? 0 : to - 1
  const shut = () => gates.write(text({ since, renewed: Date.now(), lease: GATE_LEASE, moved: shutMoved }))
  const w = await shut()
  if (!w.ok) return { end: async () => {}, failure: { code: 1, kind: "failed", message: `the deploy gate could not be shut: ${w.said}` } }
  // (renewed every third of its lease, one write at a time, until it ends)
  let renewing = Promise.resolve()
  const renew = setInterval(() => { renewing = renewing.then(async () => { const r = await shut(); if (!r.ok) err(`shem-golem ${who}: the deploy gate's lease was not renewed: ${r.said}`) }) }, GATE_LEASE / 3)
  let ended = false
  const end = async (moved, kept) => {
    if (ended) return
    ended = true
    clearInterval(renew)
    await renewing
    const r = await gates.write(text(liftFields(moved, kept)))
    if (!r.ok) err(`shem-golem ${who}: the deploy gate could not be lifted (its lease ends ${GATE_LEASE / 1000} s after its last renewal; moved stays ${shutMoved}): ${r.said}`)
    else say(moved === undefined ? "the deploy gate lifted, no protocol recorded as moved to" : to !== undefined && moved >= to ? `the deploy gate lifted: the move to Shem protocol ${moved} finished` : `the deploy gate's lease ended with moved ${moved}: a reader past protocol ${moved} answers 503 Deploying until a deploy or rollback moves its agents`)
  }
  const firstSeen = new Map()
  let quietAt, busy = []
  for (const t0 = Date.now(); ;) {
    if (stopped() !== undefined) return { end, failure: { code: 130, kind: "stopped", message: `stopped by ${stopped()}, before ${ahead}` } }
    try { busy = await gates.inFlight(components) } catch (e) { busy = [{ name: "(the listing)", why: String(e?.message ?? e).split("\n")[0] }] }
    const now = Date.now()
    for (const b of busy) if (!firstSeen.has(b.name)) firstSeen.set(b.name, now)
    if (busy.length > 0) quietAt = undefined
    else if (quietAt === undefined) quietAt = now
    else if (now - quietAt >= DRAIN_QUIET) { say(`drained in ${now - t0} ms: nothing in flight at two looks ${now - quietAt} ms apart`); return { end } }
    if (now - t0 >= drainBound) {
      for (const b of busy) err(`shem-golem ${who}: still in flight: ${b.name} (${b.why}), for at least ${Math.round((now - firstSeen.get(b.name)) / 1000)} s`)
      return { end, failure: { code: 1, kind: "drain-unfinished", message: `the work in flight did not end within the drain bound (${drainBound / 1000} s): ${busy.length} agent${busy.length === 1 ? "" : "s"} still in flight (above). Nothing ${who === "deploy" ? "deployed" : "switched"}; the gate lifted. Run the ${who} again with a longer --drain-bound, or let that work finish first` } }
    }
    await sleep(quietAt !== undefined ? DRAIN_QUIET - (now - quietAt) + 10 : 500)
  }
}
/**
 * Makes an earlier deployment of the environment `args` select current again, and moves Shem's agents to it (ticket 77;
 * decisions 509 and 513: the deploy's move, the same step 5 a deploy runs, no register). `to` is a deployment revision
 * (default: the latest before the current one). Golem's rollback (`PUT /v1/envs/{env}/current-deployment`, as the deploy
 * switches back) loads nothing; then every Shem agent (actor, function worker or helper) not on the deployment's revision of
 * its component, newer or older, is updated to it by snapshot (decision 669), unless `skipAgentUpdates`. State is not rolled back: each actor keeps
 * its state, and one whose snapshot the earlier code cannot decode is not hosted. So each moved actor is then asked
 * whether its code reads its state (`readable`), and each that does not is named: on `err` and in
 * `agents.undecodable`, `{ component, agent, actor, key, reason }`, and the rollback exits 1. Its calls answer
 * `Unavailable` (`StateUndecodable`).
 *
 * Across Shem's protocol (decision 674) it goes through the deploy's gate, `crossGate`: shut and drained before the
 * switch (`drainBound`, ms, `DRAIN_BOUND` by default), lifted to the target's protocol once the move has finished. `to`
 * naming the current deployment finishes a move left unfinished by a rollback whose process died after its switch
 * (`moved` below its recorded protocol, or no record); otherwise it is a usage mistake.
 * Resolves to `{ code, failure, deployment, previous, agents }`: `code` 0 rolled back and every agent moved; 1 some agent
 * left (each in `agents.failed`), Golem refused the switch, or the drain did not end (`drain-unfinished`, nothing
 * switched); 2 a usage mistake (`to` names no deployment, or the current
 * one; no earlier deployment); 3 Golem not reached; 4 credentials refused. `deployment` the deployment now current (as
 * `deployments` lists it), `previous` the one current before; `agents` `{ moved, skipped, failed, undecodable }`. Rejects only for a
 * bug. `out` and `err` take its lines.
 */
export const rollback = async ({ args = [], env = process.env, cwd = process.cwd(), to, skipAgentUpdates = false, out = (l) => process.stdout.write(`${l}\n`), err = (l) => process.stderr.write(`${l}\n`), sleep = (ms) => new Promise((r) => setTimeout(r, ms)), bound, drainBound = DRAIN_BOUND } = {}) => {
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
    // (the current one named: a rerun of a rollback whose process died after its switch, decision 674, its move then
    // finished below; else a usage mistake, once the gate is read)
    const resuming = target.revision === current.revision
    if (resuming && skipAgentUpdates) return failed(2, "mistake", `deployment ${target.revision} is the current one`)
    result.previous = current
    if (!(Number.isFinite(drainBound) && drainBound > 0)) return failed(2, "mistake", "--drain-bound takes a number of seconds, more than 0")
    // (decision 674: the gate, as the deploy has it, `gateTools` and `crossGate`: read through the current deployment's
    // reapers, its record naming each deployment's protocol)
    const gates = gateTools({ where: whereOf(args), cwd, env, golem: (a) => cliRun(a, { cwd, env }), rest: (path, init = {}) => get(path, init) })
    const answers = await gates.now()
    const known = answers.length > 0 && answers.every((a) => a !== undefined)
    const gateRead = known ? answers[0].text : undefined
    const prior = gateRead === undefined ? undefined : movedOf(gateRead)
    // (decision 677: the agents left off a target, as the gate lists them: the last move's, until this one's has run)
    let keptAfter = gateRead === undefined ? {} : keptOf(gateRead)
    const record = await gates.kept(environment, gateRead === undefined ? {} : recordOf(gateRead))
    const from = known && answers.every((a) => a.protocol === answers[0].protocol) ? answers[0].protocol : undefined
    if (from !== undefined) record[String(current.revision)] = from
    let toProtocol = record[String(target.revision)]
    // (a rerun: the current deployment's move unfinished, `moved` below its recorded protocol or no record of it)
    if (resuming) {
      const recorded = gateRead === undefined ? undefined : recordOf(gateRead)[String(current.revision)]
      if (recorded !== undefined && prior !== undefined && prior >= recorded) return failed(2, "mistake", `deployment ${target.revision} is the current one, and its move has finished`)
      toProtocol = recorded ?? from
      say(`deployment ${target.revision} is current, its move not finished (the gate moved to ${prior ?? "none"}, its protocol ${recorded ?? "not recorded"}): finishing it`)
    }
    const textOf = (g) => gateText({ ...g, deployments: record })
    // (the target's own code, from its agent types: one from before the gate reads none once current; one from before
    // the actor tag, decision 672, gives the move no owner for its wakers. Each said, the rollback going on)
    const targetTypes = ((await get(`envs/${environment}/deployments/${target.revision}/agent-types`))?.values ?? []).map((t) => t.agentType ?? {})
    const gateless = !targetTypes.some((t) => (t.methods ?? []).some((m) => m.name === "reap") && (t.methods ?? []).some((m) => m.name === "gate"))
    const untagged = targetTypes.some((t) => (t.methods ?? []).some((m) => m.name === "deliver" && m.description === PRE_TAG_DELIVER))
    if (toProtocol === undefined) err(`shem-golem rollback: WARNING: deployment ${target.revision} has no record of its Shem protocol (deployed before the record, decision 674, or not by shem-golem): rolled back as a change of protocol, the gate shut and the work in flight drained first`)
    if (gateless) err(`shem-golem rollback: WARNING: deployment ${target.revision}'s code is from before the deploy gate (decision 670): it reads no gate, so once it is current nothing holds new work off while Shem's agents move to it`)
    if (untagged) err(`shem-golem rollback: WARNING: deployment ${target.revision}'s code is from before the actor tag (decision 672): the move cannot tell its wakers' owners, so each waker fails the move by name (agents-left)`)
    const crosses = !known || toProtocol === undefined || answers.some((a) => a.protocol !== toProtocol) || prior !== from
    const crossing = !skipAgentUpdates && (crosses || resuming)
    // (what the gate is lifted to on every way out: before the switch, as it was; from the switch until the move has
    // finished, as shut, `toProtocol - 1`; after the move, `toProtocol`. Not crossing: as it was, but none for agents left
    // on another protocol by --skip-agent-updates, so that the next deploy or rollback moves them)
    let liftTo = skipAgentUpdates && crosses ? undefined : prior
    let crossed
    try {
      if (crossing) {
        const why = !known ? "the current deployment's code reads no deploy gate (from before it), so its protocol is not known" : toProtocol === undefined ? `deployment ${target.revision}'s protocol is not recorded` : toProtocol !== from ? `deployment ${target.revision} speaks Shem protocol ${toProtocol}, the current one ${from ?? "more than one"}` : `its agents were last moved to protocol ${prior ?? "none"}, the deployment's is ${from}`
        say(`a change of Shem's protocol (${why}): the gate shut, new work refused 503 Deploying, while the work in flight ends (at most ${drainBound / 1000} s, --drain-bound)`)
        const components = new Map((((await get(`envs/${environment}/deployments/${current.revision}/components`))?.values) ?? []).map((c) => [String(c.componentName), { revision: Number(c.revision), id: String(c.id) }]))
        crossed = await crossGate({ gates, components, to: toProtocol, text: textOf, drainBound, stopped: () => undefined, sleep, say, err, who: "rollback", ahead: "switching" })
        if (crossed.failure !== undefined) { err(`shem-golem rollback: ${crossed.failure.message}`); return failed(crossed.failure.code, crossed.failure.kind, crossed.failure.message) }
      }
      if (!resuming) {
        say(`switching environment ${environment} from deployment ${current.revision} to ${target.revision}`)
        // (Golem's switch names the record of the current deployment it replaces, its `revision`, as the deploy's switch does)
        const switchRecord = (await get(`envs/${environment}`))?.currentDeployment
        if (switchRecord?.deploymentRevision !== current.revision) return failed(1, "failed", `the current deployment changed while rolling back (now ${switchRecord?.deploymentRevision})`)
        const held = liftTo
        if (crossing) liftTo = toProtocol === undefined ? 0 : toProtocol - 1
        try { await get(`envs/${environment}/current-deployment`, { method: "PUT", body: JSON.stringify({ currentRevision: switchRecord.revision, deploymentRevision: target.revision }) }) } catch (e) {
          // (a switch known not to have happened leaves the gate as it was; one not known keeps it shut)
          const now = await get(`envs/${environment}`).then((e) => e?.currentDeployment?.deploymentRevision, () => undefined)
          if (now === current.revision) liftTo = held
          throw e
        }
        const now = (await get(`envs/${environment}`))?.currentDeployment?.deploymentRevision
        if (now !== target.revision) { if (now === current.revision) liftTo = held; return failed(1, "failed", `Golem did not make deployment ${target.revision} current (it is ${now})`) }
      } else liftTo = toProtocol === undefined ? 0 : toProtocol - 1
      // (the target's protocol, when not recorded: its reapers', now that it is current)
      if (toProtocol === undefined) {
        const after = await gates.now()
        if (after.length > 0 && after.every((a) => a !== undefined && a.protocol === after[0].protocol)) toProtocol = after[0].protocol
      }
      if (toProtocol !== undefined) record[String(target.revision)] = toProtocol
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
      // (the move finished and reported: the gate lifted to the target's protocol, any agent it left named, decision 509,
      // and kept, each it left off the target, queued, failed or held, let past `moved` on its own code, decision 677)
      keptAfter = keptFrom(moved.behind)
      if (crossing) liftTo = toProtocol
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
    } finally {
      // (a lift short of the target's protocol is a shut, which carries no `kept`, decision 677)
      const keptLift = crossing && liftTo !== toProtocol ? undefined : keptAfter
      if (crossed !== undefined) await crossed.end(liftTo, keptLift)
      else {
        const w = await gates.write(textOf(liftFields(liftTo, keptLift)))
        if (!w.ok) err(`shem-golem rollback: the deploy gate's secret could not record the rollback: ${w.said}`)
      }
    }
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
 * - `signal`: an AbortSignal whose abort acts as a signal does (its reason, a string, named as the signal);
 * - `drainBound`: ms, decision 670's drain bound (`DRAIN_BOUND` by default; `--drain-bound <s>` in `args` too, taken
 *   out of what goes to golem).
 *
 * Resolves to `{ code, failure, deployment, components, held, window, agents, forward }`: `code` the exit code the
 * script ends with (0 deployed; 1 failed; 2 refused: the server its variables name not one a deploy may use,
 * scripts/deploy-server.mjs, or the build left a Golem Effect SDK this Shem does not support, or the manifest gives
 * the environment no default for the deploy gate's secret, nothing deployed;
 * 3 the application did not start, or Golem was not reached; 4 credentials refused; 130 stopped); `failure`, when
 * not 0, `{ kind, message }` (`kind`: "stopped", "did-not-start", "unreachable", "unauthorized", "agents-left",
 * "unsupported-sdk", "gate-default-missing", "drain-unfinished" or "failed"); `deployment` the deployment current at the end (null when
 * not known); `components` each component's revision its reaper answered, `{ name, revision }`; `held` whether the
 * deployment became current with its new revisions loaded (step 0), and `window`, the milliseconds between its switch and
 * the switch back otherwise; `agents` `{ moved, skipped, failed }` (step 5: the updates asked, and each agent left on its
 * old code, `{ component, agent, reason }`); `forward` the command that switches forward, when the earlier deployment is
 * still current.
 */
export const deploy = async (options = {}) => {
  const args = [...(options.args ?? [])]
  // (`--drain-bound <seconds>`, decision 670's, this deploy's own: taken out of what goes to golem)
  let drainBound = options.drainBound ?? DRAIN_BOUND
  for (let i = args.findIndex((a) => a === "--drain-bound" || a.startsWith("--drain-bound=")); i >= 0; i = args.findIndex((a) => a === "--drain-bound" || a.startsWith("--drain-bound="))) {
    const value = args[i].includes("=") ? args[i].slice(args[i].indexOf("=") + 1) : args[i + 1]
    args.splice(i, args[i].includes("=") ? 1 : 2)
    drainBound = Number(value) * 1000
  }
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
  // (which server: all three variables or none, the developer's local server; under the test harness all three, never
  // the main local server's ports: scripts/deploy-server.mjs)
  const server = deployServer(baseEnv)
  const golemEnv = { ...baseEnv, SHEM_GOLEM_AGENT_API_URL: server.agentApi }
  const api = server.api
  const token = baseEnv.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
  /** The typed result, filled in as the deploy goes. */
  const result = { code: 0, failure: undefined, deployment: null, components: [], held: false, window: undefined,
    agents: { moved: 0, skipped: skipAgentUpdates, failed: [] }, forward: undefined }
  /** Golem's own lines that said its server was not reached, or that it refused the credentials, or that the
   *  application did not start (seen only when `golemOutput` is given: the lines then pass through here). */
  const golemSaid = { unreachable: false, unauthorized: false, didNotStart: undefined }
  // (every way out ends decision 670's gate first, `gateEnd`, once it is set: its lease no longer renewed, and lifted)
  let gateEnd = async () => {}
  const ended = async (code, kind, message) => {
    result.code = code
    if (code !== 0) result.failure = { kind, message }
    await gateEnd()
    return result
  }
  if (server.refused !== undefined) { errLine(`shem-golem deploy: refused: ${server.refused}`); return ended(2, "failed", `refused: ${server.refused}`) }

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
  /** The REST calls this deploy has made (`rest`): the moves' cost is said with them. */
  let restCalls = 0
  const rest = async (path, init = {}) => {
    restCalls++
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

  /** The throwaway loaders made, `{ component, name }`, each deleted on every way out, after the switch forward, through
   *  the REST API (each call bounded by `REST_BOUND`): `true` once none is left. */
  const loaders = [], allLoaders = []
  /** A REST call that does not throw: `{ ok, why }`. */
  const tryRest = async (path, init) => { try { await rest(path, init); return { ok: true } } catch (e) { return { ok: false, why: String(e?.message ?? e).split("\n")[0] } } }
  /** Loads a component's revision `revision` (made, or staged and not yet deployed) by a throwaway agent of its Shem log
   *  `type`, made on the component's current revision and updated to that one (automatically), which loads its code;
   *  waits until the agent runs it, at most `LOAD_BOUND`: whether it does. The loader is made by this script's own REST
   *  call, whose answer is always awaited, a signal's too (at most `REST_BOUND`): a `golem agent new` stopped by a signal
   *  after its request reached Golem left a loader made after its deletion was asked for (the fifth audit). */
  const loadWith = async (component, id, type, revision) => {
    const t = Date.now()
    const name = `${type}("shem-golem-deploy-${t}")`
    loaders.push({ component: id, name }); allLoaders.push(loaders.at(-1))
    say(`${component}: loading revision ${revision} with ${name}`)
    // (bounded as the load is, LOAD_BOUND, not as a REST call: Golem holds an agent's creation while it compiles a
    // revision, and here held a loader's past 30 s, 2026-12-13 on the main server, which failed the deploy; after a
    // signal, at most REST_BOUND more)
    const creating = new AbortController()
    let bound = setTimeout(() => creating.abort(new Error(`timeout: no answer within ${LOAD_BOUND} ms`)), signalled === undefined ? LOAD_BOUND : REST_BOUND)
    const cut = () => { clearTimeout(bound); bound = setTimeout(() => creating.abort(new Error(`timeout: no answer within ${REST_BOUND} ms of the signal`)), REST_BOUND) }
    waking.add(cut)
    const made = await tryRest(`components/${id}/workers`, { method: "POST", body: JSON.stringify({ name, env: {} }), signal: creating.signal })
    clearTimeout(bound); waking.delete(cut)
    // (a creation cut off by its bound may still be made: said, as the loader may then be left)
    if (!made.ok) allLoaders.find((m) => m.name === name).unsure = /abort|timeout/i.test(made.why)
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
  /** Each component's Shem log type in a deployment (a durable agent type whose description says so), the loader's. */
  const loaderTypes = async (env, d) => new Map((await rest(`envs/${env}/deployments/${d}/agent-types`)).values
    .filter((t) => t.agentType.mode === "Durable" && t.agentType.description.startsWith("Keeps the latest causes of this component's routers'"))
    .map((t) => [t.implementedBy.componentName, t.agentType.type_name]))
  const componentsOf = async (env, d) => new Map((await rest(`envs/${env}/deployments/${d}/components`)).values.map((c) => [c.componentName, { revision: c.revision, id: c.id }]))

  // (decision 670: the gate's secret is required of every Shem agent, as the SDK refuses an optional one (G68), and Golem
  // fails every invocation of an agent whose required secret has no value; a default in golem.yaml gives it "{}", no
  // gate, whenever it has none. So a deploy to an environment without that default is refused before anything)
  if (!(Number.isFinite(drainBound) && drainBound > 0)) { errLine("shem-golem deploy: --drain-bound takes a number of seconds, more than 0"); return ended(2, "failed", "--drain-bound takes a number of seconds, more than 0") }
  {
    const m = args.findIndex((a) => a === "-A" || a === "--app-manifest-path")
    const manifest = m >= 0 ? args[m + 1] : "golem.yaml"
    const file = isAbsolute(manifest) ? manifest : join(cwd, manifest)
    const name = environmentOf(where)
    if (existsSync(file) && !gateDefaultsOf(file).has(name)) {
      const message = `${file} (or a file it includes) gives environment ${name} no default for Shem's deploy gate, the secret ${DEPLOY_SECRET}: every Shem agent declares it, and Golem fails each of their invocations while it has no value. Add, at the top level:\n${gateDefaultLine(name)}\nnothing deployed`
      errLine(`shem-golem deploy: ${message}`)
      return ended(2, "gate-default-missing", message)
    }
  }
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
  // (a card that cannot view its own agent makes every live agent of its type unmovable: Golem loads an agent's snapshot,
  // on an update, under the new revision's card, and denies the load, so the agent stays on its old code (decision
  // 553; scripts/unmovable.mjs makes agents unmovable so). Said loudly before deploying, by type, with how
  // many live agents it has; the deploy goes on, as it is the application's card to give)
  try {
    const m = args.findIndex((a) => a === "-A" || a === "--app-manifest-path")
    const manifest = m >= 0 ? args[m + 1] : "golem.yaml"
    const text = readFileSync(isAbsolute(manifest) ? manifest : join(cwd, manifest), "utf8")
    const blind = []
    let section = false, type, grants = []
    const done = () => { if (type !== undefined && grants.length > 0 && !grants.some((g) => g === "agent(?agent) @ ?agent : view : *" || g.endsWith(`/${type}(*)) @ ?agent : view : *`))) blind.push(type) }
    for (const l of text.split("\n")) {
      if (/^\S/.test(l)) { if (section) done(); section = /^agents:\s*$/.test(l); type = undefined; grants = []; continue }
      if (!section) continue
      const t = /^ {2}(\w+):\s*$/.exec(l)
      if (t) { done(); type = t[1]; grants = []; continue }
      const g = /^\s+- ["'](.*)["']\s*$/.exec(l)
      if (g && type !== undefined) grants.push(g[1])
    }
    if (section) done()
    if (blind.length > 0 && env !== undefined && before !== undefined) {
      for (const [name, { id }] of await componentsOf(env, before)) {
        const counts = new Map()
        for (let cursor; ;) {
          const page = await rest(`components/${id}/workers/find`, { method: "POST", body: JSON.stringify({ count: 200, precise: true, ...(cursor ? { cursor } : {}) }) })
          for (const a of page?.workers ?? []) { const n = a.agentId?.agentId ?? ""; const k = n.slice(0, n.indexOf("(")); if (blind.includes(k)) counts.set(k, (counts.get(k) ?? 0) + 1) }
          cursor = page?.cursor
          if (!cursor) break
        }
        for (const [k, n] of counts) errLine(`shem-golem deploy: WARNING: ${name}: the new card of ${k} cannot view its own agent (no "agent(?agent) @ ?agent : view : *"): Golem will deny the update of each of its ${n} live agents, which stay on their old code, unmovable (npm run cards gives the card Shem needs)`)
      }
    }
  } catch (e) {
    if (e instanceof Stopped) { errLine(`shem-golem deploy: ${e.message}, before deploying`); return ended(130, "stopped", `${e.message}, before deploying`) }
    say(`the new cards' views not checked: ${String(e?.message ?? e).split("\n")[0]}`)
  }

  // (decision 670: a deploy across a change of Shem's protocol shuts the gate, drains the work in flight, deploys, moves
  // every agent by snapshot and lifts the gate, `{ moved }` its protocol then; any other deploy writes the gate open.
  // The secret is written before every `golem deploy` (a stale lease of a deploy that died cleared so) and cannot be
  // read back through Golem's CLI, so each component's reaper reads it: `gate`, typed, answering on either protocol)
  // (decision 674: the gate's tools, rollback's too, `gateTools`; the record of each deployment's protocol, pruned to the
  // deployments Golem still lists, written with every write of the secret)
  const gates = gateTools({ where, cwd, env: golemEnv, golem, rest })
  let gateMoved, movedTo, deployStarted = false
  const record = {}
  // (decision 677: the agents left off a target, as the gate lists them: the last move's, until this one's has run)
  let keptAfter = {}
  /** The new deployment, once current, recorded at the protocol its reapers answer (not this script's own: a build of
   *  another protocol is deployed so too), unless they do not all answer one. */
  const recordDeployed = async () => {
    if (env === undefined || result.deployment === null || result.deployment === before || record[String(result.deployment)] !== undefined) return
    const after = await gates.now().catch(() => [])
    if (after.length > 0 && after.every((a) => a !== undefined && a.protocol === after[0].protocol)) record[String(result.deployment)] = after[0].protocol
  }
  const gateWith = (g) => gateText(env === undefined ? g : { ...g, deployments: { ...record } })
  {
    if (signalled !== undefined) { errLine(`shem-golem deploy: stopped by ${signalled}, before deploying`); return ended(130, "stopped", `stopped by ${signalled}, before deploying`) }
    const answers = env !== undefined && before !== undefined ? await gates.now() : []
    const known = answers.every((a) => a !== undefined)
    gateMoved = known && answers.length > 0 ? movedOf(answers[0].text) : undefined
    if (env !== undefined) Object.assign(record, await gates.kept(env, known && answers.length > 0 ? recordOf(answers[0].text) : {}))
    if (known && answers.length > 0) keptAfter = keptOf(answers[0].text)
    if (before !== undefined && known && answers.length > 0 && answers.every((a) => a.protocol === answers[0].protocol)) record[String(before)] = answers[0].protocol
    const crossing = !skipAgentUpdates && before !== undefined && (!known || answers.some((a) => a.protocol !== PROTOCOL) || gateMoved !== PROTOCOL)
    if (!crossing) {
      // (open: `{ moved }` kept when every reaper and the gate say this protocol; otherwise none, a first deploy's, or
      // one whose agents are not moved, `skipAgentUpdates`, so that the next deploy moves them. Written again on every
      // way out, the record then naming the new deployment, and `{ moved }` once its agents are)
      const open = known && answers.length > 0 && gateMoved === PROTOCOL && !skipAgentUpdates ? PROTOCOL : undefined
      let last = gateWith(liftFields(open, keptAfter))
      const w = await gates.write(last)
      if (!w.ok) { errLine(`shem-golem deploy: the deploy gate's secret ${DEPLOY_SECRET} could not be written: ${w.said}`); return ended(1, "failed", `the deploy gate's secret could not be written: ${w.said}`) }
      if (skipAgentUpdates && before !== undefined) say("the deploy gate stays open with its agents not moved (--skip-agent-updates): the next deploy shuts it, drains and moves them")
      gateEnd = async () => {
        gateEnd = async () => {}
        await recordDeployed()
        const m = movedTo ?? open
        const text = gateWith(liftFields(m, keptAfter))
        if (text === last) return
        const r = await gates.write(text)
        if (!r.ok) errLine(`shem-golem deploy: the deploy gate's secret could not record the deploy: ${r.said}`)
        else last = text
      }
    } else {
      const reasons = !known ? "a component's code reads no deploy gate (from before it), so its protocol is not known" : answers.some((a) => a.protocol !== PROTOCOL) ? `the deployment speaks Shem protocol ${[...new Set(answers.map((a) => a.protocol))].join(", ")}, this build ${PROTOCOL}` : `its agents were last moved to protocol ${gateMoved ?? "none"}, this build's is ${PROTOCOL}`
      say(`a change of Shem's protocol (${reasons}): the gate shut, new work refused 503 Deploying, while the work in flight ends (at most ${drainBound / 1000} s, --drain-bound)`)
      const crossed = await crossGate({ gates, components: await componentsOf(env, before), to: PROTOCOL, text: gateWith, drainBound, stopped: () => signalled, sleep, say, err: errLine, who: "deploy", ahead: "deploying" })
      // (on every way out: `{ moved: PROTOCOL }` once the move has finished; else, nothing deployed yet, the gate as it
      // was; else `PROTOCOL - 1`, the new code's readers refused until a deploy moves its agents)
      // (and `kept` only with the full lift: a shut carries none, decision 677)
      gateEnd = async () => { gateEnd = async () => {}; await recordDeployed(); await crossed.end(movedTo ?? (deployStarted ? PROTOCOL - 1 : gateMoved), movedTo !== undefined ? keptAfter : undefined) }
      if (crossed.failure !== undefined) { errLine(`shem-golem deploy: ${crossed.failure.message}`); return ended(crossed.failure.code, crossed.failure.kind, crossed.failure.message) }
    }
  }

  // 0. `golem deploy` talks to Golem's REST API through a proxy of this script's (`GOLEM_BUILTIN_LOCAL_URL`, the CLI's
  // local server's URL; another server's environment does not use it, and goes to step 1). The deploy uploads each
  // component's new revision to the environment's staging area, and then asks Golem to make the staged revisions a
  // deployment, current at once (`POST /v1/envs/{env}/deployments`). The proxy holds that last call while each changed
  // component's staged revision is loaded by a throwaway loader updated to it, and only then sends it on: the deployment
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
    const [current, stagedNow, oldLoaders] = await Promise.all([componentsOf(env, before), rest(`envs/${env}/components`), loaderTypes(env, before)])
    for (const c of stagedNow.values) expected.set(c.componentName, c.revision)
    const changed = stagedNow.values.filter((c) => current.get(c.componentName)?.revision !== c.revision)
    for (const c of changed) {
      stopIfSignalled()
      const type = oldLoaders.get(c.componentName)
      // (the staged revision's own log type: in its metadata)
      const meta = await rest(`components/${c.id}/revisions/${c.revision}`)
      if (type === undefined || meta?.metadata?.agentMethodStreams?.[type] === undefined) { say(`${c.componentName}: no Shem log on both revisions; not loaded before the deployment`); return }
      const r = await loadWith(c.componentName, c.id, type, c.revision)
      if (!r.loaded) { say(`${c.componentName}: staged revision ${c.revision} not loaded by its loader (${r.shown})`); return }
      staged.add(c.componentName)
      say(`${c.componentName}: revision ${c.revision} loaded in ${r.ms} ms, before its deployment`)
    }
    preloaded = true
  }
  // (the proxy sends the CLI's calls where the CLI would have: its local server, by default the local server's URL)
  const cliTarget = server.cli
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
  deployStarted = true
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
    errLine(`shem-golem deploy: deployment ${before} is still current: switch to the new one with golem deploy --revision ${after} -Y ${where.join(" ")}, then run shem deploy golem again, which moves Shem's agents to it (until then, across a change of Shem's protocol, its routers answer 503 Deploying, decision 670)`)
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
  /** Deletes the throwaway loaders, after the switch forward. */
  const deleteLoaders = async () => {
    for (const loader of [...loaders]) {
      try {
        const r = await fetch(`${api}/v1/components/${loader.component}/workers/${encodeURIComponent(loader.name)}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(REST_BOUND) })
        if (r.ok || r.status === 404) { loaders.splice(loaders.indexOf(loader), 1); continue }
        errLine(`shem-golem deploy: could not delete the throwaway agent ${loader.name}: ${r.status} ${(await r.text()).slice(0, 300)}`)
      } catch (e) { errLine(`shem-golem deploy: could not delete the throwaway agent ${loader.name}: ${String(e?.message ?? e)}`) }
    }
    return loaders.length === 0
  }

  // 2. each changed component's new revision loaded by a throwaway loader updated to it, while the old deployment serves
  const loadedEarly = new Set(staged)
  let failure
  try {
    if (watchError !== undefined) throw watchError
    stopIfSignalled()
    if (deployTimedOut) throw new Error(`golem deploy did not end within ${LOAD_BOUND} ms`)
    if (code !== 0 && golemSaid.didNotStart !== undefined) throw new DidNotStart(golemSaid.didNotStart)
    if (code !== 0) throw new Error(`golem deploy exited with ${code}`)
    if (after !== undefined) {
      const [oldRevisions, newRevisions, oldLoaders, newLoaders] = await Promise.all([componentsOf(env, before), componentsOf(env, after), loaderTypes(env, before), loaderTypes(env, after)])
      for (const [component, { revision, id }] of newRevisions) {
        stopIfSignalled()
        if (oldRevisions.get(component)?.revision === revision) { loadedEarly.add(component); continue }
        const type = oldLoaders.get(component)
        if (type === undefined || newLoaders.get(component) !== type) { say(`${component}: no Shem log on both revisions; loaded after the switch`); continue }
        const r = await loadWith(component, id, type, revision)
        if (r.loaded) { loadedEarly.add(component); say(`${component}: revision ${revision} loaded in ${r.ms} ms, before the switch`) }
        else if (r.didNotStart !== undefined) throw new DidNotStart(r.didNotStart)
        else say(`${component}: revision ${revision} not loaded by its loader (${r.shown}); loaded after the switch`)
      }
      stopIfSignalled()
    }
  } catch (e) { failure = e }
  finally {
    // (every way out from here: traffic switched forward first, then the throwaway loaders deleted; but not forward to a
    // deployment whose application did not start: the earlier one stays current, and the command that switches forward is
    // said)
    const forwarded = failure instanceof DidNotStart && switchedBack ? stayBack() : await forward()
    const loadersGone = await deleteLoaders()
    const unsure = loaders.length === 0 ? allLoaders.filter((m) => m.unsure) : []
    if (failure !== undefined || !loadersGone || !forwarded || unsure.length > 0) {
      if (!loadersGone) errLine(`shem-golem deploy: the throwaway agents ${loaders.map((m) => m.name).join(", ")} are left`)
      if (unsure.length > 0) errLine(`shem-golem deploy: the creation of ${unsure.map((m) => m.name).join(", ")} had no answer within its bound: deleted, but Golem may still make it`)
      await sayCurrent()
      const why = failure instanceof Stopped ? failure.message : failure instanceof DidNotStart ? `${DID_NOT_START}: ${failure.message}` : `failed: ${String(failure?.message ?? failure).split("\n")[0]}`
      if (failure !== undefined) errLine(`shem-golem deploy: ${why}`)
      if (failure instanceof Stopped) return ended(130, "stopped", why)
      if (failure instanceof DidNotStart) return ended(3, "did-not-start", why)
      if (failure === undefined) return ended(1, "failed", !forwarded ? "the earlier deployment is still current" : !loadersGone ? "throwaway agents are left" : "a throwaway agent may still be made")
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
      // (each try that does not answer the revision said every 30 s, with what it answered: never silent for minutes)
      const t0 = Date.now()
      let said = t0
      for (;;) {
        stopIfSignalled()
        const t = Date.now()
        // (`--no-stream` for `revision`: the CLI's live stream of the reaper's output, a phantom that
        // Golem reported not found (not made yet, or deleted, as it deletes itself once it has answered), reconnected
        // without pause until the CLI was stopped at its bound: up to 4,463 connections a minute in a busy run of
        // 2026-12-14, which held every other request to that server, the deploy's own included, past the deploy check's 4
        // minutes. The result is printed without the stream. An earlier provider's reaper, which has no `revision`, is
        // still read from the stream's end marker)
        const r = await golem(["agent", "invoke", ...where, ...(probe ? ["--no-stream"] : []), "--format", "json", `${type}()`, ...(probe ? ["revision", ...envelope({})] : ["reap", ...envelope({ names: [], attempt: 0 })])], { bound: Math.max(1000, DEADLINE - Date.now()) })
        stopIfSignalled()
        let answered, refused
        try {
          // (a new agent runs its component's current revision, so a `reap` that finished says it is loaded: the CLI then
          // fails to fetch its result, as the reaper has deleted itself)
          answered = probe
            ? answerOf(json(r.stdout.split("\n").filter((l) => l.includes('"agent.invoke"')).pop() ?? "").resultJson?.value)
            : r.stdout.includes('"kind":"invocation-finished"') ? revision : undefined
        } catch (e) {
          // (a refusal is the reaper's answer; anything else, no answer to read: the CLI's own words are classified below)
          answered = undefined
          if (String(e?.message ?? e).startsWith("refused: ")) refused = String(e.message)
        }
        // (its component's initialization failed: no load to wait for)
        const notStarted = didNotStart(r.stdout) ?? didNotStart(r.stderr)
        if (answered !== revision && notStarted !== undefined) throw new DidNotStart(`${component}: ${notStarted}`)
        if (answered === revision) {
          const known = result.components.find((c) => c.name === component)
          if (known === undefined) result.components.push({ name: component, revision: Number(revision) }); else known.revision = Number(revision)
        }
        if (answered === revision) return `${component}: revision ${revision} answered in ${Date.now() - t} ms${loadedEarly.has(component) ? "" : " (loaded after the switch)"}`
        // (an answer no retry changes, `answerKind`: a refusal, or the CLI's validation of the call, failed at once, named)
        if (answered === undefined) {
          const said = refused ?? cliSaid(r)
          if (refused !== undefined || answerKind(said) === "permanent") throw new Error(`${component}: revision ${revision}: ${type}'s ${probe ? "revision" : "reap"} answered permanently, so it is not tried again: ${String(said).slice(0, 600)}`)
        }
        if (Date.now() > DEADLINE) throw new Error(`${component}: revision ${revision} not loaded in ${LOAD_BOUND} ms (last answer: ${answered ?? cliSaid(r)})`)
        if (Date.now() - said >= 30_000) { said = Date.now(); say(`${component}: revision ${revision} not answered yet, ${Math.round((said - t0) / 1000)} s in (last answer: ${String(answered ?? cliSaid(r)).slice(0, 300)})`) }
        await sleep(1000)
      }
    }
    // (one at a time: a load waits for the lock any other holds)
    for (const [component, reaper] of reapers) say(await load(component, reaper))
    // each component's pool made (those not made yet: every component's senders), now, after the deploy, so that none is made on a request's path during the next one, when Golem holds
    // every agent's creation (README, Deploy)
    for (const [component, { type, pool }] of reapers) {
      if (!pool) continue
      stopIfSignalled()
      const r = await golem(["agent", "invoke", ...where, "--no-stream", "--format", "json", `${type}()`, "pool", ...envelope({})], { bound: Math.max(1000, DEADLINE - Date.now()) })
      let made
      try { made = answerOf(json(r.stdout.split("\n").filter((l) => l.includes('"agent.invoke"')).pop() ?? "").resultJson?.value) } catch { made = undefined }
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
      // (an agent Golem will not move is left where it is, on its old code, and reported loudly: decision 509; the
      // deploy then ends "agents-left", decision 508)
      const restBefore = restCalls
      const moved = await updateAgents({ rest, say, err: errLine, components, sleep })
      // (moved: the gate lifted with this protocol, an agent Golem would not move left as decision 509 has it, and
      // each agent left off the revision kept, decision 677)
      keptAfter = keptFrom(moved.behind)
      movedTo = PROTOCOL
      say(`${restCalls - restBefore} REST calls for the moves${moved.failed.length > 0 ? `; ${moved.failed.length} left on their old revision` : ""}`)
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
