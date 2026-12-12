// Deploy without holding a request for the new code's load (`npm run deploy -- -L`; every argument goes to
// `golem deploy`, and the environment flags among them to the calls after it).
//
// Golem switches traffic to a deployment's new revisions at once, and loads a revision's code into its executor on
// that revision's first use. On Golem 1.6.1 on macOS that load can take minutes (seen: 24 s to 138 s), waiting for a
// lock held while other code is unloaded, so a request that comes first waits for it, past Golem's 60 s cut-off for an
// HTTP request (README, Deploy). So this script:
//   1. runs `golem deploy`, and the moment the environment's current deployment changes, switches it back to the one
//      before (Golem's rollback: it loads nothing, and takes milliseconds);
//   2. loads each component's new revision while the old deployment serves traffic: it makes a throwaway agent of the
//      component's Shem mover (a durable agent type every Shem host has, with nothing in its constructor) on the old
//      revision and updates it to the new one, which loads the new code, then deletes it;
//   3. switches forward to the new deployment, which loads nothing either; and
//   4. invokes `revision` on a new phantom of each component's `ShemReaper` and returns once each answers with the
//      deployed revision.
// A request that comes between the deploy's switch and the switch back (`window`, printed, a few milliseconds) can
// still wait for the load. With no earlier deployment, or a component without a mover on both revisions (an earlier
// provider's), or no access to Golem's REST API (`SHEM_GOLEM_API_URL` and `SHEM_GOLEM_API_TOKEN`, by default the local
// server's), that component is loaded at step 4 instead, after traffic has switched to it.
//
// Once it has switched back, every way out switches forward first: a failure (a REST call refused or timed out, each
// bounded to `REST_BOUND`; a `golem` command that fails or runs past its bound) or SIGINT, SIGTERM or SIGHUP (each
// handled between steps: a `golem` command running then is stopped by the signal too, or runs to its bound). The
// throwaway mover is deleted on every way out too. The switch forward is tried three times; if Golem's REST API still
// refuses it, the script says which deployment to switch to (`golem deploy --revision <n>`) and exits non-zero.
// SIGKILL cannot be handled.
import { spawn, spawnSync } from "node:child_process"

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
/** How long one REST call, and one `golem` command (but the deploy itself, and the loads, bounded by `DEADLINE`), may take. */
const REST_BOUND = 30_000, GOLEM_BOUND = 5 * 60_000
const golem = (a, o = {}) => spawnSync("golem", a, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: GOLEM_BOUND, ...o })
const json = (text) => JSON.parse(text.slice(text.search(/[[{]/)))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const say = (s) => console.log(`shem-golem deploy: ${s}`)
const api = (process.env.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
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

// (a signal, once it has switched back: handled between steps, by switching forward and exiting)
let signalled
class Stopped extends Error {}
const stopIfSignalled = () => { if (signalled !== undefined) throw new Stopped(`stopped by ${signalled}`) }
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => { signalled ??= signal })

const started = Date.now()
// (the environment and its current deployment, before the deploy)
let env, before
try {
  const listed = golem(["component", "list", ...where, "--format", "json"])
  env = json(listed.stdout).components?.[0]?.environmentId
  if (env !== undefined) before = (await rest(`envs/${env}`)).currentDeployment?.deploymentRevision
} catch (e) { say(`no switching back (${String(e?.message ?? e).split("\n")[0]}): the new code loads after traffic switches to it`) }

// 1. the deploy, watched: switched back the moment it becomes current
let after, window
const child = spawn("golem", ["deploy", "-Y", ...args], { stdio: "inherit" })
const exited = new Promise((resolve) => child.on("exit", (code) => resolve(code ?? 1)))
let done = false
exited.then(() => { done = true })
let watchError
if (before !== undefined) {
  try {
    for (;;) {
      const last = done
      const current = (await rest(`envs/${env}`)).currentDeployment
      if (current.deploymentRevision !== before) {
        const seen = Date.now()
        after = current.deploymentRevision
        await rest(`envs/${env}/current-deployment`, { method: "PUT", body: JSON.stringify({ currentRevision: current.revision, deploymentRevision: before }) })
        window = Date.now() - seen
        break
      }
      if (last) break
      await sleep(5)
    }
  } catch (e) { watchError = e }   // (the deploy goes on: waited for below, then switched forward if it was switched back)
}
const code = await exited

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
      if (attempt < 3) await sleep(2000)
    }
  }
  console.error(`shem-golem deploy: deployment ${before} is still current: switch to the new one with golem deploy --revision ${after} -Y ${where.join(" ")}`)
  return false
}
/** The throwaway mover not yet deleted, if any (deleted on every way out). */
let mover
const deleteMover = () => {
  if (mover === undefined) return true
  const gone = golem(["agent", "delete", ...where, mover])
  if (gone.status === 0) { mover = undefined; return true }
  console.error(`shem-golem deploy: could not delete the throwaway agent ${mover}: ${(gone.stderr || gone.stdout || String(gone.error ?? "")).slice(-300)}`)
  return false
}

// 2. each changed component's new revision loaded by a throwaway mover updated to it, while the old deployment serves
const loadedEarly = new Set()
let failure
try {
  if (watchError !== undefined) throw watchError
  if (code !== 0) throw new Error(`golem deploy exited with ${code}`)
  if (after !== undefined) {
    say(`switched back to deployment ${before} ${window} ms after deployment ${after} became current`)
    const components = async (d) => new Map((await rest(`envs/${env}/deployments/${d}/components`)).values.map((c) => [c.componentName, c.revision]))
    const movers = async (d) => new Map((await rest(`envs/${env}/deployments/${d}/agent-types`)).values
      .filter((t) => t.agentType.mode === "Durable" && t.agentType.description.startsWith("Moves a Shem actor's agent"))
      .map((t) => [t.implementedBy.componentName, t.agentType.type_name]))
    const [oldRevisions, newRevisions, oldMovers, newMovers] = await Promise.all([components(before), components(after), movers(before), movers(after)])
    for (const [component, revision] of newRevisions) {
      stopIfSignalled()
      if (oldRevisions.get(component) === revision) { loadedEarly.add(component); continue }
      const type = oldMovers.get(component)
      if (type === undefined || newMovers.get(component) !== type) { say(`${component}: no Shem mover on both revisions; loaded after the switch`); continue }
      const t = Date.now()
      mover = `${type}("shem-golem-deploy-${t}")`
      say(`${component}: loading revision ${revision} with ${mover}`)
      const made = golem(["agent", "new", ...where, mover])
      stopIfSignalled()
      const updated = made.status === 0 && golem(["agent", "update", ...where, mover, "automatic", String(revision)]).status === 0
      let on
      for (const deadline = t + 10 * 60_000; updated && Date.now() < deadline; await sleep(1000)) {
        stopIfSignalled()
        const got = golem(["agent", "get", ...where, mover, "--format", "json"])
        on = /"componentRevision":\s*(\d+)/.exec(got.stdout)?.[1]
        if (on === String(revision) || /failed-?update/i.test(got.stdout)) break
      }
      const shown = made.status !== 0 ? made.stderr.slice(-200) : `on ${on}`
      if (!deleteMover()) throw new Error(`the throwaway agent of ${component} was not deleted`)
      if (on === String(revision)) { loadedEarly.add(component); say(`${component}: revision ${revision} loaded in ${Date.now() - t} ms, before the switch`) }
      else say(`${component}: revision ${revision} not loaded by its mover (${shown}); loaded after the switch`)
    }
    stopIfSignalled()
  }
} catch (e) { failure = e }
finally {
  // (every way out from here: the throwaway mover deleted, traffic switched forward)
  const moverGone = deleteMover()
  const forwarded = await forward()
  if (failure !== undefined || !moverGone || !forwarded) {
    if (failure !== undefined) console.error(`shem-golem deploy: ${failure instanceof Stopped ? failure.message : `failed: ${String(failure?.message ?? failure).split("\n")[0]}`}`)
    process.exit(failure instanceof Stopped ? 130 : code !== 0 ? code : 1)
  }
}

// 4. each component's reaper answers with the deployed revision (and loads it, if step 2 did not)
const listed = golem(["agent-type", "list", ...where, "--format", "json"])
if (listed.status !== 0) { console.error(`shem-golem deploy: listing agent types failed: ${listed.stderr}`); process.exit(1) }
// (each component's Shem reaper: an ephemeral agent type with `reap`. Its `revision` answers its component's revision;
// an earlier provider's reaper has none, and is invoked with `reap` of no agents, which deletes only itself)
const reapers = new Map()
for (const t of json(listed.stdout).agentTypes ?? []) {
  const names = new Set((t.agentType.methods ?? []).map((m) => m.name))
  if (t.agentType.mode === "Ephemeral" && names.has("reap"))
    reapers.set(t.implementedBy.componentName, { type: t.agentType.type_name, revision: String(t.implementedBy.componentRevision), probe: names.has("revision") })
}
if (reapers.size === 0) { console.error("shem-golem deploy: no component has a Shem reaper to load it with"); process.exit(1) }

// (each component's load, retried while it lasts: a call cut off by a timeout of the CLI's or the server's is tried
// again, and each retry waits for the same load; at most ten minutes in all)
const DEADLINE = Date.now() + 10 * 60_000
const load = async (component, { type, revision, probe }) => {
  for (;;) {
    if (signalled !== undefined) throw new Error(`stopped by ${signalled}, with ${component} not yet answering`)
    const t = Date.now()
    const r = golem(["agent", "invoke", ...where, "--format", "json", `${type}()`, ...(probe ? ["revision"] : ["reap", "[]", "0"])], { timeout: Math.max(1000, DEADLINE - Date.now()) })
    let answered
    try {
      // (a new agent runs its component's current revision, so a `reap` that finished says it is loaded: the CLI then
      // fails to fetch its result, as the reaper has deleted itself)
      answered = probe
        ? json(r.stdout.split("\n").filter((l) => l.includes('"agent.invoke"')).pop() ?? "").resultJson?.value?.value
        : r.stdout.includes('"kind":"invocation-finished"') ? revision : undefined
    } catch { answered = undefined }
    if (answered === revision) return `${component}: revision ${revision} answered in ${Date.now() - t} ms${loadedEarly.has(component) ? "" : " (loaded after the switch)"}`
    if (Date.now() > DEADLINE) throw new Error(`${component}: revision ${revision} not loaded in ten minutes (last answer: ${answered ?? (r.stderr || r.stdout).slice(-300)})`)
    await sleep(1000)
  }
}
try {
  // (one at a time: a load waits for the lock any other holds)
  for (const [component, reaper] of reapers) say(await load(component, reaper))
} catch (e) { console.error(`shem-golem deploy: ${e.message}`); process.exit(1) }
say(`deployed and loaded in ${Date.now() - started} ms`)
