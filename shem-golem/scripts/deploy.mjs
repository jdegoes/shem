// Deploy without holding a request for the new code's load (`npm run deploy -- -L`; every argument goes to
// `golem deploy`, and the environment flags among them to the calls after it).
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
//      deployed revision.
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
// SIGHUP are acted on at once: the `golem` command running then is stopped (SIGTERM), a wait is cut short, and the script
// exits 130; a signal during step 0 leaves the earlier deployment current (the held call is refused), and deletes the
// throwaway movers. Once it has
// switched back, every way out (a failure, a bound reached, a signal) switches forward first, then deletes the throwaway
// movers (through the REST API, each call bounded by `REST_BOUND`). The switch forward is tried three times; if
// Golem's REST API still refuses it, the script says which deployment to switch to (`golem deploy --revision <n>`) and
// exits non-zero. SIGKILL cannot be handled.
import { spawn } from "node:child_process"
import { createServer } from "node:http"

const args = process.argv.slice(2)
// (the arguments that select where to deploy, which the calls after the deploy need too)
const selecting = new Set(["-L", "--local", "-C", "--cloud"])
const valued = new Set(["-E", "--environment", "--profile", "-A", "--app-manifest-path", "-P", "--preset", "--config-dir"])
const where = []
for (let i = 0; i < args.length; i++) {
  if (selecting.has(args[i]) || args[i] === "-X" || args[i] === "--disable-app-manifest-discovery") where.push(args[i])
  else if (valued.has(args[i]) && i + 1 < args.length) where.push(args[i], args[++i])
  else if ([...valued].some((v) => args[i].startsWith(`${v}=`))) where.push(args[i])
}
/** How long one REST call, one `golem` command, and `golem deploy` or one component's load (and step 4 in all) may take.
 *  Measured (2026-12-12): REST calls take milliseconds (the switch 3 ms to 12 ms), and 30 s is three times the bound
 *  Shem's provider gives each (10 s); `golem` commands other than the deploy take under a second; a whole deploy
 *  (`golem deploy` and both loads) took up to 61 s, and one load up to 23.1 s, on a server whose component cache was
 *  full, and a load took 97 s to 138 s on the server of about 150 deployments before this script loaded revisions
 *  ahead (README, Deploy): ten minutes is over four times that slowest load. */
const REST_BOUND = 30_000, GOLEM_BOUND = 5 * 60_000, LOAD_BOUND = 10 * 60_000
const json = (text) => JSON.parse(text.slice(text.search(/[[{]/)))
const say = (s) => console.log(`shem-golem deploy: ${s}`)
const api = (process.env.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"

// (a signal: noted, the `golem` command running stopped, a wait cut short; acted on by the step that sees it)
let signalled
class Stopped extends Error {}
const running = new Set()
const waking = new Set()
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => {
  signalled ??= signal
  for (const child of running) child.kill("SIGTERM")
  for (const wake of waking) wake()
})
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
  const child = spawn("golem", a, { stdio: inherit ? ["ignore", "inherit", "inherit"] : ["ignore", "pipe", "pipe"], ...(env === undefined ? {} : { env: { ...process.env, ...env } }) })
  running.add(child)
  let stdout = "", stderr = "", timedOut = false
  child.stdout?.on("data", (d) => { stdout += d })
  child.stderr?.on("data", (d) => { stderr += d })
  const timer = setTimeout(() => { timedOut = true; child.kill("SIGKILL") }, bound)
  const done = (status) => { clearTimeout(timer); running.delete(child); resolve({ status, stdout, stderr: timedOut ? `${stderr}\n(stopped at its bound, ${bound} ms)` : stderr, timedOut }) }
  child.on("error", (e) => { stderr += String(e); done(1) })
  child.on("close", (code) => done(code ?? 1))
})
const rest = async (path, init = {}) => {
  const r = await fetch(`${api}/v1/${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(REST_BOUND) })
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
const movers = []
/** Loads a component's revision `revision` (made, or staged and not yet deployed) by a throwaway agent of its Shem mover
 *  `type`, made on the component's current revision and updated to that one (`golem agent update ... automatic`), which
 *  loads its code; waits until the agent runs it, at most `LOAD_BOUND`: whether it does. */
const loadWithMover = async (component, id, type, revision) => {
  const t = Date.now()
  const name = `${type}("shem-golem-deploy-${t}")`
  movers.push({ component: id, name })
  say(`${component}: loading revision ${revision} with ${name}`)
  const made = await golem(["agent", "new", ...where, name])
  stopIfSignalled()
  const updated = made.status === 0 && (await golem(["agent", "update", ...where, name, "automatic", String(revision)])).status === 0
  let on
  for (const deadline = t + LOAD_BOUND; updated && Date.now() < deadline; await sleep(1000)) {
    stopIfSignalled()
    const got = await golem(["agent", "get", ...where, name, "--format", "json"], { bound: Math.min(GOLEM_BOUND, Math.max(1000, deadline - Date.now())) })
    stopIfSignalled()
    on = /"componentRevision":\s*(\d+)/.exec(got.stdout)?.[1]
    if (on === String(revision) || /failed-?update/i.test(got.stdout)) break
  }
  if (on === String(revision)) return { loaded: true, ms: Date.now() - t }
  return { loaded: false, shown: made.status !== 0 ? made.stderr.slice(-200) : `on ${on}` }
}
/** Each component's Shem mover type in a deployment (a durable agent type whose description says so). */
const moverTypes = async (env, d) => new Map((await rest(`envs/${env}/deployments/${d}/agent-types`)).values
  .filter((t) => t.agentType.mode === "Durable" && t.agentType.description.startsWith("Moves a Shem actor's agent"))
  .map((t) => [t.implementedBy.componentName, t.agentType.type_name]))
const componentsOf = async (env, d) => new Map((await rest(`envs/${env}/deployments/${d}/components`)).values.map((c) => [c.componentName, { revision: c.revision, id: c.id }]))

const started = Date.now()
// (the environment and its current deployment, before the deploy)
let env, before
try {
  const listed = await golem(["component", "list", ...where, "--format", "json"])
  stopIfSignalled()
  env = json(listed.stdout).components?.[0]?.environmentId
  if (env !== undefined) before = (await rest(`envs/${env}`)).currentDeployment?.deploymentRevision
} catch (e) {
  if (e instanceof Stopped) { console.error(`shem-golem deploy: ${e.message}, before deploying`); process.exit(130) }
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
  preloaded = true
}
// (the proxy sends the CLI's calls where the CLI would have: its local server, by default the local server's URL)
const cliTarget = (process.env.GOLEM_BUILTIN_LOCAL_URL ?? "http://localhost:9881").replace(/\/+$/, "")
const proxy = await new Promise((resolve) => {
  const server = createServer((req, res) => {
    const chunks = []
    req.on("data", (c) => chunks.push(c))
    req.on("end", async () => {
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
    })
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
        say(`switched back to deployment ${before} ${window} ms after deployment ${after} became current`)
        break
      }
      // (a signal before the deploy made a deployment current: the deploy is stopped, and looked at once more below)
      if (last || signalled !== undefined) break
      // (while a held deploy loads its revisions, nothing can become current: looked at less often)
      await sleep(preloading ? 250 : 5)
    }
  } catch (e) { watchError = e }   // (the deploy goes on: waited for below, then switched forward if it was switched back)
}
const { status: code, timedOut: deployTimedOut } = await deployed
proxy.close()

/** Switch forward to the new deployment, if it was switched back: three tries; `true` once it is current. */
let switchedBack = after !== undefined
const forward = async () => {
  if (!switchedBack) return true
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const t = Date.now()
      await switchTo(env, after)
      switchedBack = false
      say(`switched to deployment ${after} in ${Date.now() - t} ms`)
      return true
    } catch (e) {
      say(`switching to deployment ${after} failed (try ${attempt} of 3): ${String(e?.message ?? e).split("\n")[0]}`)
      // (not cut short by a signal: the switch forward is what a signal waits for)
      if (attempt < 3) await new Promise((resolve) => setTimeout(resolve, 2000))
    }
  }
  console.error(`shem-golem deploy: deployment ${before} is still current: switch to the new one with golem deploy --revision ${after} -Y ${where.join(" ")}`)
  return false
}
/** Deletes the throwaway movers, after the switch forward. */
const deleteMovers = async () => {
  for (const mover of [...movers]) {
    try {
      const r = await fetch(`${api}/v1/components/${mover.component}/workers/${encodeURIComponent(mover.name)}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(REST_BOUND) })
      if (r.ok || r.status === 404) { movers.splice(movers.indexOf(mover), 1); continue }
      console.error(`shem-golem deploy: could not delete the throwaway agent ${mover.name}: ${r.status} ${(await r.text()).slice(0, 300)}`)
    } catch (e) { console.error(`shem-golem deploy: could not delete the throwaway agent ${mover.name}: ${String(e?.message ?? e)}`) }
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
      else say(`${component}: revision ${revision} not loaded by its mover (${r.shown}); loaded after the switch`)
    }
    stopIfSignalled()
  }
} catch (e) { failure = e }
finally {
  // (every way out from here: traffic switched forward first, then the throwaway movers deleted)
  const forwarded = await forward()
  const moverGone = await deleteMovers()
  if (failure !== undefined || !moverGone || !forwarded) {
    if (!moverGone) console.error(`shem-golem deploy: the throwaway agents ${movers.map((m) => m.name).join(", ")} are left`)
    if (failure !== undefined) console.error(`shem-golem deploy: ${failure instanceof Stopped ? failure.message : `failed: ${String(failure?.message ?? failure).split("\n")[0]}`}`)
    process.exit(failure instanceof Stopped ? 130 : code !== 0 ? code : 1)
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
      const r = await golem(["agent", "invoke", ...where, "--format", "json", `${type}()`, ...(probe ? ["revision"] : ["reap", "[]", "0"])], { bound: Math.max(1000, DEADLINE - Date.now()) })
      stopIfSignalled()
      let answered
      try {
        // (a new agent runs its component's current revision, so a `reap` that finished says it is loaded: the CLI then
        // fails to fetch its result, as the reaper has deleted itself)
        answered = probe
          ? json(r.stdout.split("\n").filter((l) => l.includes('"agent.invoke"')).pop() ?? "").resultJson?.value?.value
          : r.stdout.includes('"kind":"invocation-finished"') ? revision : undefined
      } catch { answered = undefined }
      if (answered === revision) return `${component}: revision ${revision} answered in ${Date.now() - t} ms${loadedEarly.has(component) ? "" : " (loaded after the switch)"}`
      if (Date.now() > DEADLINE) throw new Error(`${component}: revision ${revision} not loaded in ${LOAD_BOUND} ms (last answer: ${answered ?? (r.stderr || r.stdout).slice(-300)})`)
      await sleep(1000)
    }
  }
  // (one at a time: a load waits for the lock any other holds)
  for (const [component, reaper] of reapers) say(await load(component, reaper))
  // each router component's pool of inbox agents made (those not made yet), now, after the deploy, so that none is made
  // on a request's path during the next one, when Golem holds every agent's creation (README, Deploy)
  for (const [component, { type, pool }] of reapers) {
    if (!pool) continue
    stopIfSignalled()
    const r = await golem(["agent", "invoke", ...where, "--format", "json", `${type}()`, "pool"], { bound: Math.max(1000, DEADLINE - Date.now()) })
    let made
    try { made = json(r.stdout.split("\n").filter((l) => l.includes('"agent.invoke"')).pop() ?? "").resultJson?.value?.value } catch { made = undefined }
    if (made === undefined) throw new Error(`${component}: its pool of inbox agents was not made: ${(r.stderr || r.stdout).slice(-300)}`)
    if (made > 0) say(`${component}: its ${made} pool inboxes are there`)
  }
} catch (e) {
  console.error(`shem-golem deploy: ${e instanceof Stopped ? `${e.message}, after the switch forward` : e.message}`)
  process.exit(e instanceof Stopped ? 130 : 1)
}
say(`deployed and loaded in ${Date.now() - started} ms`)
