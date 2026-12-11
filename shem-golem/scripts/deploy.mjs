// Deploy, then load each component's new revision before returning (`npm run deploy -- -L`; every argument goes to
// `golem deploy`, and the environment flags among them to the calls after it).
//
// Golem switches traffic to a deployment's new revisions at once, and loads a revision's code into its executor on
// that revision's first use. On Golem 1.6.1 on macOS that load can wait a minute or more (seen: 36 s to 167 s) for a
// lock held while other code is unloaded, past Golem's 60 s cut-off for an HTTP request (README, "the first request
// after a deploy"). So this script makes that first use itself: once `golem deploy` returns it invokes `revision` on a
// new phantom of each component's `ShemReaper` (a Shem host's helper, one per component; a new agent runs its
// component's latest revision), and returns only once each has answered with the deployed revision. A request that
// comes while it runs can still wait for the load; one that comes after it does not.
import { spawnSync } from "node:child_process"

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
const golem = (a, o = {}) => spawnSync("golem", a, { encoding: "utf8", maxBuffer: 256 * 1024 * 1024, ...o })
const json = (text) => JSON.parse(text.slice(text.search(/[[{]/)))

const started = Date.now()
const deployed = golem(["deploy", "-Y", ...args], { stdio: "inherit" })
if (deployed.status !== 0) process.exit(deployed.status ?? 1)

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
const DEADLINE = started + 10 * 60_000
const load = async (component, { type, revision, probe }) => {
  for (let attempt = 1; ; attempt++) {
    const t = Date.now()
    const r = golem(["agent", "invoke", ...where, "--format", "json", `${type}()`, ...(probe ? ["revision"] : ["reap", "[]", "0"])])
    let answered
    try {
      // (a new agent runs its component's latest revision, so a `reap` that finished says it is loaded: the CLI then
      // fails to fetch its result, as the reaper has deleted itself)
      answered = probe
        ? json(r.stdout.split("\n").filter((l) => l.includes('"agent.invoke"')).pop() ?? "").resultJson?.value?.value
        : r.stdout.includes('"kind":"invocation-finished"') ? revision : undefined
    } catch { answered = undefined }
    if (answered === revision) return `${component}: revision ${revision} loaded in ${Date.now() - t} ms`
    if (Date.now() > DEADLINE) throw new Error(`${component}: revision ${revision} not loaded in ten minutes (last answer: ${answered ?? (r.stderr || r.stdout).slice(-300)})`)
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
}
try {
  // (one at a time: a load waits for the lock any other holds)
  for (const [component, reaper] of reapers) console.log(`shem-golem deploy: ${await load(component, reaper)}`)
} catch (e) { console.error(`shem-golem deploy: ${e.message}`); process.exit(1) }
console.log(`shem-golem deploy: deployed and loaded in ${Date.now() - started} ms`)
