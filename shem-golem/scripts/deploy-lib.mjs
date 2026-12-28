// shem-golem's deploy library (`shem-golem/deploy`, deploy.mjs; ticket 76) without a Golem server: `deploy()` against
// a `golem` of this script's own on PATH and a stand-in for Golem's REST API, for what the library adds to the script
// it was: its typed result (the deployment, each component's revision, the agents moved and those left behind), the
// exit codes it ends with (3 for an application that did not start, without waiting for its load, and for a server not
// reached; 130 stopped), Golem's own lines given to `golemOutput`, and the wrappers (`npm run deploy`'s
// scripts/deploy.mjs, scripts/deployment.mjs) over it; and decision 670's gate (DL10 to DL13): a manifest whose
// environment has no default for the gate's secret refused before anything, the secret written before every golem
// deploy, and a deploy across Shem's protocol shutting the gate and draining (unfinished at its bound, named; drained,
// deployed and lifted moved). Golem's own part (the hold, the switch back and forward, the
// loads) is checked on a server by deploy-check and scripts/cli-deploy.mjs. In test.sh's setup part.
// Mutants (`--mutants`, after this run passes): the library copied as package.json's `files` ship it, into a folder of
// its own (node_modules linked), and this script run again against that copy (SHEM_DEPLOY_LIB_MODULE): first unmutated,
// the control, which must pass DL8 and DL14; then `rollback-inspect-bare`, rollback's `inspect` sent without the
// envelope (decision 654), which must fail DL8 on its envelope assertion; and decision 674's `rollback-skips-drain` (a
// rollback crossing no gate) and `rollback-rerun-refused` (the rerun of a rollback that died after its switch refused
// as a usage mistake), each failing DL14; and decision 677's `kept-unwritten` (a rollback's lift writing no `kept`)
// and `kept-excludes-queued` (update-agents.mjs's `behind` without the agents it queued), each failing DL14's `kept`
// assertions. A mutant verdict counts only after its control passed.
// `--waits` prints the timed waits one run of this script makes, in ms, each derived from its source (ticket 181):
// test.sh's progress deadline for the step is its hang guard plus these.
//   node scripts/deploy-lib.mjs [--mutants | --waits]
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { chmodSync, cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { envelope, PROTOCOL } from "../wire-envelope.mjs"
// (the library: this package's, or the copy a mutant run names, SHEM_DEPLOY_LIB_MODULE)
const LIB = process.env.SHEM_DEPLOY_LIB_MODULE
const { currentDeployment, deploy, deployments, DID_NOT_START, DRAIN_QUIET, HistoryError, installedSdk, rollback, SUPPORTED_SDK } =
  await import(LIB !== undefined ? pathToFileURL(LIB).href : "../deploy.mjs")

// ---- the timed waits of one run (ticket 181), each read from its source. Every other stretch of a run is work of its
// own (node processes started, the stand-in golem, the REST stand-in), with no wait to derive: test.sh's hang guard
// covers it. The drain (deploy.mjs's crossGate) looks every DRAIN_LOOK ms while something is in flight and, once it
// finds nothing, looks again DRAIN_QUIET + QUIET_PAST ms later; it ends at that second look, or at the first look at
// or past its drain bound. A move (update-agents.mjs) looks again every UPDATE_LOOK ms until each agent is on its
// revision; the stand-in moves each at once, so each move waits one look.
/** The drain bounds these checks set below the default: DL12's and DL14's `stuck` and DL13's `timer` (ms); DL12's `flagged`
 *  (`--drain-bound 2`, s). Every other drain here finds nothing in flight (the counter Idle) and ends at its second look. */
const STUCK_BOUND = 1500, FLAGGED_BOUND = 2
const waitsOf = () => {
  const lib = dirname(LIB ?? fileURLToPath(new URL("../deploy.mjs", import.meta.url)))
  const read = (f, re) => {
    const m = [...readFileSync(join(lib, f), "utf8").matchAll(new RegExp(re, "g"))]
    if (m.length !== 1) throw new Error(`deploy-lib --waits: ${f}: /${re}/ found ${m.length} times, not once`)
    return m[0].slice(1).map(Number)
  }
  const [QUIET_PAST, DRAIN_LOOK] = read("deploy.mjs", "await sleep\\(quietAt !== undefined \\? DRAIN_QUIET - \\(now - quietAt\\) \\+ (\\d+) : (\\d+)\\)")
  const [UPDATE_LOOK] = read("update-agents.mjs", "        await sleep\\((\\d+)\\)")
  const quiet = DRAIN_QUIET + QUIET_PAST, bounded = (ms) => Math.ceil(ms / DRAIN_LOOK) * DRAIN_LOOK
  const terms = [
    // (the drains that find nothing: DL12's `drained`, DL13's `asleep`, DL14's rollbacks across the protocol: to a
    // deployment not recorded, to one recorded lower, and the rerun that finishes a move)
    ["quiet drains", 5, quiet],
    // (the drains held to STUCK_BOUND by a counter in flight for good: DL12's `stuck`, DL13's `timer`, DL14's `stuck`)
    ["stuck drains", 3, bounded(STUCK_BOUND)],
    ["the flagged drain", 1, bounded(FLAGGED_BOUND * 1000)],
    // (DL1's deploy's move, and DL14's six rollbacks that move agents)
    ["moves", 7, UPDATE_LOOK]
  ]
  return { terms, total: terms.reduce((a, [, n, ms]) => a + n * ms, 0) }
}
if (process.argv.includes("--waits")) {
  const { terms, total } = waitsOf()
  console.error(terms.map(([what, n, ms]) => `${what}: ${n} x ${ms} ms`).join("; "))
  console.log(total)
  process.exit(0)
}

const here = dirname(dirname(fileURLToPath(import.meta.url)))
const work = mkdtempSync(join(tmpdir(), "shem-golem-deploy-lib-"))
const ok = (name) => console.log(`ok - ${name}`)
/** A script run to its end, not blocking this process (whose stand-in REST API it calls): its status and output. */
const node = (args, options) => new Promise((done) => {
  const child = spawn(process.execPath, args, { ...options, stdio: ["ignore", "pipe", "pipe"] })
  let stdout = "", stderr = ""
  child.stdout.on("data", (d) => { stdout += d })
  child.stderr.on("data", (d) => { stderr += d })
  child.on("close", (status) => done({ status, stdout, stderr }))
})

// ---- the stand-in REST API: one environment, E, and one component, app:main (c1), deployed as deployment 2
const state = { current: undefined, updates: [], refuse: false, agentsAt: 2, moved: {}, inFlight: "Suspended", extra: [], types: [] }
const rest = createServer((req, res) => {
  const chunks = []
  req.on("data", (c) => chunks.push(c))
  req.on("end", () => {
    const send = (status, body) => res.writeHead(status, { "content-type": "application/json" }).end(body === undefined ? "" : JSON.stringify(body))
    const url = req.url ?? ""
    if (url === "/__deployed") { state.current = 2; return send(200, {}) }
    if (url === "/v1/envs/E") return send(200, { currentDeployment: state.current === undefined ? null : { deploymentRevision: state.current, revision: 9 } })
    if (state.refuse) return send(401, { error: "unauthorized" })
    if (url === "/v1/envs/E/current-deployment" && req.method === "PUT") {
      const body = JSON.parse(Buffer.concat(chunks).toString() || "{}")
      if (body.currentRevision !== 9) return send(409, { error: "not the current revision" })
      state.current = body.deploymentRevision
      return send(200, {})
    }
    // (no Shem log on either: the new revision loaded after the switch, a deploy with one before it, decision 670's)
    if (/^\/v1\/envs\/E\/deployments\/[12]\/agent-types$/.test(url)) return send(200, { values: state.types })
    if (url === "/v1/envs/E/deployments/2/components") return send(200, { values: [{ componentName: "app:main", revision: 3, id: "c1" }] })
    if (url === "/v1/envs/E/deployments/1/components") return send(200, { values: [{ componentName: "app:main", revision: 2, id: "c1" }] })
    if (url === "/v1/envs/E/deployments") return send(200, { values: [
      { environmentId: "E", revision: 1, version: "0.0.1", deploymentHash: "h1" },
      { environmentId: "E", revision: 2, version: "", deploymentHash: "h2" }] })
    if (url === "/v1/components/c1/workers/find") return send(200, { workers: [
      { agentId: { agentId: "ShemCounter(\"a\")" }, componentRevision: state.agentsAt, status: "Idle" },
      { agentId: { agentId: "ShemCounter(\"b\")" }, componentRevision: state.agentsAt, status: state.inFlight },
      ...state.extra.map((a) => ({ componentRevision: state.agentsAt, ...a }))] })
    const update = /^\/v1\/components\/c1\/workers\/(.+)\/update$/.exec(url)
    if (update !== null) {
      const name = decodeURIComponent(update[1])
      state.updates.push(name)
      if (name === "ShemCounter(\"b\")") return send(409, { error: "refused by the stand-in" })
      state.moved[name] = JSON.parse(Buffer.concat(chunks).toString()).targetRevision
      return send(200, {})
    }
    // (an agent read back: "a" moved, "b" still on its revision)
    if (url.startsWith("/v1/components/c1/workers/")) { const name = decodeURIComponent(url.slice("/v1/components/c1/workers/".length)); return send(200, { componentRevision: state.moved[name] ?? state.agentsAt, updates: [] }) }
    send(404, { error: `no ${url}` })
  })
})
await new Promise((done) => rest.listen(0, "127.0.0.1", done))
const api = `http://127.0.0.1:${rest.address().port}`

// ---- the stand-in golem: FAKE picks what it does; each call's arguments go to FAKE_LOG
const bin = join(work, "bin")
mkdirSync(bin)
const log = join(work, "golem.log")
// (an ES module, beside the `golem` that runs it: the folder has no package.json to say so)
writeFileSync(join(bin, "golem"), `#!/bin/sh\nexec "${process.execPath}" "${join(bin, "golem.mjs")}" "$@"\n`)
writeFileSync(join(bin, "golem.mjs"), `import { appendFileSync } from "node:fs"
const args = process.argv.slice(2)
appendFileSync(process.env.FAKE_LOG, JSON.stringify(args) + "\\n")
const fake = process.env.FAKE ?? ""
const has = (...words) => words.every((w) => args.includes(w))
if (has("component", "list") && fake === "unreachable") { console.error("error: tcp connect error: Connection refused (os error 61)"); process.exit(1) }
if (has("component", "list")) { console.log(JSON.stringify({ components: [{ environmentId: "E" }] })); process.exit(0) }
// (the build: on Golem 1.6.5 its check may move the SDK; FAKE=sdk-moved stands for that, writing another version)
if (args[0] === "build") {
  // (FAKE=build-fails: a build that fails with no word the deploy acts on, so a deploy that got as far as its build ends
  // there, "failed": DL10's included default, judged by that state, not by a drain it would go on to, ticket 181)
  if (fake === "build-fails") { console.error("error: the stand-in's build failed"); process.exit(1) }
  if (fake === "sdk-moved") {
    const { mkdirSync, writeFileSync } = await import("node:fs")
    mkdirSync("node_modules/@golemcloud/effect-golem", { recursive: true })
    writeFileSync("node_modules/@golemcloud/effect-golem/package.json", JSON.stringify({ name: "@golemcloud/effect-golem", version: "9.9.9" }))
  }
  process.exit(0)
}
// (the deploy gate's secret, decision 670: written, never read back)
if (args[0] === "secret") process.exit(fake === "secret-fails" ? 1 : 0)
if (args[0] === "deploy") {
  console.log("Deploying app (Golem's own output)")
  if (fake === "unreachable") { console.error("error: error sending request for url (" + process.env.GOLEM_BUILTIN_LOCAL_URL + "/v1/envs): tcp connect error: Connection refused (os error 61)"); process.exit(1) }
  if (fake === "build-did-not-start") { console.error("error: component build failed: Error: shem: ${DID_NOT_START}: the Layer failed at pre-initialization"); process.exit(1) }
  await fetch(process.env.SHEM_GOLEM_API_URL + "/__deployed", { method: "POST" })
  process.exit(0)
}
if (has("agent-type", "list")) {
  console.log(JSON.stringify({ agentTypes: [
    { agentType: { type_name: "ShemReaper", mode: "Ephemeral", description: "", methods: [{ name: "reap" }, { name: "revision" }, { name: "pool" }, ...(process.env.FAKE_GATE === undefined ? [] : [{ name: "gate" }])] }, implementedBy: { componentName: "app:main", componentRevision: 3 } },
    { agentType: { type_name: "ShemCounter", mode: "Durable", description: "", methods: [{ name: "deliver" }, { name: "exists" }, { name: "waiting" }] }, implementedBy: { componentName: "app:main", componentRevision: 3 } }] }))
  process.exit(0)
}
if (has("agent", "invoke")) {
  if (fake === "did-not-start") { console.error("error: invocation failed: agent initialization failed: Error: shem: ${DID_NOT_START}: the Layer failed: boom"); process.exit(1) }
  // (the method follows the agent, Type(...); a Shem method's envelope arguments after it, decision 566; no regex here:
  // this script is a template literal, which would eat its backslashes)
  const method = args[args.findIndex((a) => a.includes("(") && a.endsWith(")")) + 1]
  if (method === "inspect" && fake === "inspect-fails") { console.error("error: invocation failed: a reason"); process.exit(1) }
  // (inspect refused by an agent on code of another protocol, decision 516: its declared error, as the CLI prints it)
  if (method === "inspect" && fake === "inspect-refused") { console.log(JSON.stringify({ type: "agent.invoke", resultJson: { value: { kind: "result", value: { tag: "err", value: { value: { fields: [{ value: "protocol 9 asked, this code speaks 8" }] } } } } } })); process.exit(0) }
  // (inspect: ShemCounter("a") unreadable with FAKE=undecodable)
  const inspected = fake === "undecodable" && args.includes('ShemCounter("a")')
    ? { actor: "Counter", key: "a", turn: 3, readable: false, reason: "Counter a: its state does not decode under the current Schemas: a reason" }
    : { actor: "Counter", key: "a", turn: 3, readable: true }
  if (method === "gate") { console.log(JSON.stringify({ type: "agent.invoke", resultJson: { value: { value: process.env.FAKE_GATE } } })); process.exit(0) }
  console.log(JSON.stringify({ type: "agent.invoke", resultJson: { value: { value: method === "revision" ? "3" : method === "inspect" ? JSON.stringify(inspected) : 0 } } }))
  process.exit(0)
}
console.error("the stand-in golem has no " + args.join(" ")); process.exit(2)
`)
chmodSync(join(bin, "golem"), 0o755)
const env = (fake = "", more = {}) => ({ ...process.env, ...more, PATH: `${bin}:${process.env.PATH}`, FAKE: fake, FAKE_LOG: log, SHEM_GOLEM_API_URL: api, SHEM_GOLEM_AGENT_API_URL: api, GOLEM_BUILTIN_LOCAL_URL: api })
const calls = () => readFileSync(log, "utf8").trim().split("\n").filter((l) => l !== "").map((l) => JSON.parse(l))
/** One deploy, from a fresh environment (no deployment yet): its result, its lines and the golem calls it made. */
const run = async (options = {}, fake = "", { current, more } = {}) => {
  state.current = current
  state.updates = []
  writeFileSync(log, "")
  const out = [], err = [], golem = []
  const t0 = Date.now()
  const result = await deploy({ args: ["-L"], cwd: work, env: env(fake, more), out: (l) => out.push(l), err: (l) => err.push(l), golemOutput: (l) => golem.push(l), ...options })
  return { result, out, err, golem, calls: calls(), ms: Date.now() - t0 }
}

try {
  // DL1: a first deploy, its agents moved: one update asked, one refused (agents-left, exit 1, the typed result)
  const first = await run()
  assert.equal(first.result.code, 1, `exit 1: ${JSON.stringify([first.out, first.err, first.result])}`)
  assert.deepEqual(first.result.failure?.kind, "agents-left")
  assert.deepEqual([first.result.deployment, first.result.components, first.result.held, first.result.window],
    [2, [{ name: "app:main", revision: 3 }], false, undefined], "the deployment current, each component's revision answered")
  assert.deepEqual(first.result.agents.moved, 1, "the updates asked")
  assert.equal(first.result.agents.skipped, false)
  assert.deepEqual(first.result.agents.failed.map((f) => [f.component, f.agent]), [["app:main", "ShemCounter(\"b\")"]], "the agent refused, typed")
  assert.match(first.result.agents.failed[0].reason, /409 .*refused by the stand-in/, "with Golem's reason")
  assert.deepEqual(state.updates, ["ShemCounter(\"a\")", "ShemCounter(\"b\")"])
  assert.ok(first.out.some((l) => /^shem-golem deploy: app:main: revision 3 answered in \d+ ms/.test(l)), "its lines, as the script said them")
  assert.ok(first.err.some((l) => l.startsWith("shem-golem update-agents: app:main: refused, so it stays on its old revision: ShemCounter(\"b\"): ")), "the refusal said on err")
  assert.deepEqual(first.golem, ["Deploying app (Golem's own output)"], "golem deploy's own lines given to golemOutput")
  assert.deepEqual(first.calls.find((a) => a[0] === "deploy"), ["deploy", "-Y", "-L"], "golem deploy -Y with the args")
  ok("DL1 deploy() resolves to its typed result: the deployment current, each component's revision its reaper answered, the agents moved (updates asked) and each one left behind with Golem's reason (exit 1, agents-left), its lines through out and err, golem deploy's own through golemOutput")

  // DL2: --skip-agent-updates: no agent moved, exit 0
  const skipped = await run({ skipAgentUpdates: true })
  assert.deepEqual([skipped.result.code, skipped.result.failure, skipped.result.agents], [0, undefined, { moved: 0, skipped: true, failed: [] }])
  assert.deepEqual(state.updates, [], "no update asked")
  assert.ok(skipped.out.includes("shem-golem deploy: agent updates skipped (--skip-agent-updates): every Shem agent stays on its revision until something moves it"))
  ok("DL2 skipAgentUpdates: exit 0, no update asked, said, agents { moved 0, skipped true }")

  // DL3: the application did not start: the reaper's error says so, and the deploy ends with 3 at once
  const broken = await run({}, "did-not-start")
  assert.deepEqual([broken.result.code, broken.result.failure?.kind], [3, "did-not-start"], JSON.stringify(broken.err))
  assert.equal(broken.result.failure.message, `${DID_NOT_START}: app:main: the Layer failed: boom`)
  assert.equal(broken.err.at(-1), `shem-golem deploy: ${DID_NOT_START}: app:main: the Layer failed: boom`)
  assert.ok(broken.ms < 10_000, `not waited for a load that cannot come (${broken.ms} ms)`)
  assert.equal(broken.calls.filter((a) => a.includes("invoke")).length, 1, "the reaper asked once")
  // (its build: golem deploy's own lines say so)
  const built = await run({}, "build-did-not-start")
  assert.deepEqual([built.result.code, built.result.failure?.kind, built.result.failure?.message], [3, "did-not-start", `${DID_NOT_START}: the Layer failed at pre-initialization`])
  ok("DL3 an application that did not start (hostApp's DID_NOT_START in the reaper's error, or in golem deploy's): exit 3, did-not-start with why, at once, not at the load's bound")

  // DL4: Golem's server not reached: 3 when golem deploy's lines are read (golemOutput), its own code when inherited
  const unreached = await run({}, "unreachable")
  assert.deepEqual([unreached.result.code, unreached.result.failure?.kind], [3, "unreachable"])
  assert.ok(unreached.golem.some((l) => l.includes("Connection refused")))
  const inherited = await run({ golemOutput: undefined }, "unreachable")
  assert.deepEqual([inherited.result.code, inherited.result.failure?.kind], [1, "failed"], "inherited: golem deploy's exit code, as the script had")
  ok("DL4 golem deploy failing: exit 3, unreachable, from Golem's own lines given to golemOutput; with them inherited, golem deploy's exit code, as npm run deploy always ended")

  // DL5: stopped: a signal (the abort) before the deploy: 130, golem deploy never run
  const stop = new AbortController()
  stop.abort("SIGTERM")
  const stopped = await run({ signal: stop.signal })
  assert.deepEqual([stopped.result.code, stopped.result.failure?.kind], [130, "stopped"])
  assert.ok(!stopped.calls.some((a) => a[0] === "deploy"), "golem deploy not run")
  assert.ok(stopped.err.includes("shem-golem deploy: stopped by SIGTERM, before deploying"))
  ok("DL5 an aborted signal acts as a signal: exit 130, stopped, named by its reason; golem deploy not run")

  // DL6: the wrappers: npm run deploy's scripts/deploy.mjs (its flag taken out, its exit code the deploy's) and
  // scripts/deployment.mjs (currentDeployment)
  state.current = undefined
  writeFileSync(log, "")
  const script = await node([join(here, "scripts", "deploy.mjs"), "-L", "--skip-agent-updates"], { cwd: work, env: env() })
  assert.equal(script.status, 0, script.stderr)
  assert.ok(script.stdout.includes("Deploying app (Golem's own output)"), "golem deploy's lines inherited, as they were")
  assert.match(script.stdout, /^shem-golem deploy: deployed and loaded in \d+ ms$/m)
  assert.deepEqual(calls().find((a) => a[0] === "deploy"), ["deploy", "-Y", "-L"], "--skip-agent-updates not passed to golem deploy")
  // (a first deploy again: nothing to drain, decision 670)
  state.current = undefined
  const failing = await node([join(here, "scripts", "deploy.mjs"), "-L"], { cwd: work, env: env("did-not-start") })
  assert.equal(failing.status, 3, "exits with the deploy's code")
  const current = await node([join(here, "scripts", "deployment.mjs")], { cwd: work, env: env() })
  assert.deepEqual([current.status, current.stdout.trim()], [0, "2"], current.stderr)
  assert.deepEqual(await currentDeployment({ args: ["-L"], env: env(), cwd: work }), { environment: "E", deployment: 2 })
  ok("DL6 the wrappers over it: scripts/deploy.mjs (npm run deploy: --skip-agent-updates its own, golem's lines inherited, its exit code the deploy's) and scripts/deployment.mjs (currentDeployment: the environment's current deployment)")

  // DL7: deployments(): the environment's deployments, newest first, each component's revision; typed failures
  state.current = 2
  assert.deepEqual(await deployments({ args: ["-L"], env: env(), cwd: work }), { environment: "E", current: 2, deployments: [
    { revision: 2, version: null, hash: "h2", created: null, components: [{ name: "app:main", revision: 3 }] },
    { revision: 1, version: "0.0.1", hash: "h1", created: null, components: [{ name: "app:main", revision: 2 }] }] })
  const refused = async (fake, kind) => {
    const e = await deployments({ args: ["-L"], env: env(fake), cwd: work }).then(() => undefined, (e) => e)
    assert.ok(e instanceof HistoryError, `${kind}: a HistoryError`)
    assert.equal(e.kind, kind)
  }
  await refused("unreachable", "unreachable")
  state.refuse = true
  await refused("", "unauthorized")
  state.refuse = false
  ok("DL7 deployments(): the environment's deployments newest first, each with its version label (null when empty), hash, time (null when Golem gives none) and each component's revision; a HistoryError, unreachable or unauthorized, when it cannot be read")

  // DL8: rollback(): the switch back, then the deploy's move of each agent to the earlier revision (above it), then each
  // moved actor asked whether that code reads its state (ticket 77, criteria 2 and 3)
  // (decision 674: the gate as the current deployment's reapers read it, its record naming each deployment's protocol)
  const gateAt = (deployments, moved = PROTOCOL, protocol = PROTOCOL) => ({ FAKE_GATE: JSON.stringify({ protocol, text: JSON.stringify({ moved, deployments }) }) })
  const rolled = async (options, fake = "") => {
    state.current = 2; state.agentsAt = 3; state.moved = {}; state.updates.length = 0
    writeFileSync(log, "")
    const out = [], err = []
    const r = await rollback({ args: ["-L"], env: env(fake, gateAt({ 1: PROTOCOL, 2: PROTOCOL })), cwd: work, out: (l) => out.push(l), err: (l) => err.push(l), sleep: async () => {}, bound: 50, ...options })
    return { ...r, out, err, golem: calls(), updates: [...state.updates] }
  }
  const back = await rolled({})
  assert.equal(state.current, 1, "deployment 1 current")
  assert.deepEqual([back.deployment?.revision, back.previous?.revision], [1, 2])
  assert.deepEqual(back.updates, ['ShemCounter("a")', 'ShemCounter("b")'], "both agents, above the revision, asked to move back")
  assert.deepEqual(state.moved, { 'ShemCounter("a")': 2 }, "a manual update to revision 2")
  assert.deepEqual(back.golem.filter((a) => a.includes("inspect")), [["agent", "invoke", "-L", "--no-stream", "--format", "json", 'ShemCounter("a")', "inspect", ...envelope({})]], "the moved actor asked for its inspection, enveloped (decision 566); b, left, not")
  assert.deepEqual([back.code, back.failure?.kind, back.agents.failed.map((f) => f.agent), back.agents.undecodable], [1, "agents-left", ['ShemCounter("b")'], []], "b refused: exit 1, named")
  assert.ok(back.out.some((l) => /app:main: 2 Shem agents off \(2 above it\) revision 2/.test(l)), back.out.join("\n"))
  const bad = await rolled({}, "undecodable")
  assert.deepEqual([bad.code, bad.failure?.kind, bad.agents.undecodable], [1, "undecodable", [{ component: "app:main", agent: 'ShemCounter("a")', actor: "Counter", key: "a", reason: "Counter a: its state does not decode under the current Schemas: a reason" }]], "the undecodable actor named")
  assert.ok(bad.err.some((l) => l.startsWith('shem-golem rollback: app:main: ShemCounter("a") is not hosted: its state does not decode')), bad.err.join("\n"))
  const silent = await rolled({}, "inspect-fails")
  assert.deepEqual([silent.code, silent.agents.failed.map((f) => f.agent)], [1, ['ShemCounter("b")', 'ShemCounter("a")']], "an actor that does not answer: in failed")
  const other = await rolled({}, "inspect-refused")
  assert.deepEqual([other.code, other.agents.failed.map((f) => f.agent)], [1, ['ShemCounter("b")', 'ShemCounter("a")']], "an actor that refuses its inspection: in failed")
  assert.ok(other.agents.failed.at(-1).reason.includes("protocol 9 asked, this code speaks 8"), `the refusal named: ${JSON.stringify(other.agents.failed)}`)
  const left = await rolled({ skipAgentUpdates: true })
  assert.deepEqual([left.code, left.updates, left.agents.skipped, state.current], [0, [], true, 1], "--skip-agent-updates: switched, nothing moved")
  const mistakes = [await rolled({ to: 2 }), await rolled({ to: 7 })]
  assert.deepEqual(mistakes.map((m) => [m.code, m.failure?.kind, m.updates.length]), [[2, "mistake", 0], [2, "mistake", 0]], "the current one, or none: a usage mistake")
  state.current = 2

  state.current = 2
  ok("DL8 rollback(): makes the deployment before the current one current, moves each Shem agent above its revision back with a manual update (one refused: exit 1, named), asks each moved actor's inspect and names each whose state that code cannot read in agents.undecodable (exit 1) or that does not answer or refuses by name (decision 516) in agents.failed; --skip-agent-updates moves nothing; the current deployment or none named is a usage mistake")

  // DL9: an SDK the build leaves that this Shem does not support (ticket 108): exit 2, named, before golem deploy
  const sdkDir = join(work, "node_modules", "@golemcloud", "effect-golem")
  writeFileSync(log, "")
  state.current = undefined
  const moved = await run({}, "sdk-moved")
  assert.deepEqual([moved.result.code, moved.result.failure?.kind], [2, "unsupported-sdk"], JSON.stringify(moved.result))
  assert.match(moved.result.failure.message, new RegExp(`effect-golem 9\\.9\\.9 installed, and this Shem supports ${SUPPORTED_SDK[0].replace(/\./g, "\\.")}`))
  assert.ok(moved.err.some((l) => l.includes("effect-golem 9.9.9") && l.includes("nothing deployed")), moved.err.join("\n"))
  assert.ok(!moved.calls.some((a) => a[0] === "deploy"), "golem deploy not run")
  assert.equal(state.current, undefined, "nothing deployed")
  writeFileSync(join(sdkDir, "package.json"), JSON.stringify({ name: "@golemcloud/effect-golem", version: SUPPORTED_SDK[0] }))
  assert.equal(installedSdk(join(work, "deeper", "still")), SUPPORTED_SDK[0], "found above the application's folder")
  const supported = await run({})
  assert.equal(supported.result.code, 0, "the supported SDK deploys")
  assert.ok(supported.calls.findIndex((a) => a[0] === "build") < supported.calls.findIndex((a) => a[0] === "deploy"), "built, then deployed")
  rmSync(join(work, "node_modules"), { recursive: true, force: true })
  ok("DL9 an SDK the build leaves that this Shem does not support (Golem 1.6.5's check moving it) makes the deploy exit 2, naming both versions, before golem deploy; the supported one, found at or above the application's folder, deploys")

  // DL10 to DL12: decision 670's gate. The secret written before every golem deploy; a manifest whose environment has
  // no default for it refused before anything; a deploy across Shem's protocol shuts the gate and drains first
  const writes = (r) => r.calls.filter((a) => a[0] === "secret").map((a) => a[a.indexOf("--value") + 1])
  {
    const bare = join(work, "no-default")
    mkdirSync(bare, { recursive: true })
    writeFileSync(join(bare, "golem.yaml"), "manifestVersion: 1.6.0\napp: app\nenvironments:\n  local:\n    server: local\n")
    const err = []
    const quietly = (cwd, args, fake = "") => { writeFileSync(log, ""); err.length = 0; return deploy({ args, cwd, env: env(fake), out: () => {}, err: (l) => err.push(l), golemOutput: () => {} }) }
    const refused = await quietly(bare, ["-L"])
    assert.deepEqual([refused.code, refused.failure?.kind], [2, "gate-default-missing"], JSON.stringify(err))
    assert.ok(err.some((l) => l.includes("environment local") && l.includes('secretDefaults:\n  local:\n    shemDeploy: "{}"')), `names the environment and gives the lines: ${err.join(" | ")}`)
    assert.deepEqual(calls(), [], "nothing built or deployed")
    // (a default in an included file counts; another environment needs its own)
    writeFileSync(join(bare, "golem.yaml"), "manifestVersion: 1.6.0\napp: app\nincludes:\n  - more-*.yaml\nenvironments:\n  local:\n    server: local\n")
    writeFileSync(join(bare, "more-gate.yaml"), 'secretDefaults:\n  local:\n    shemDeploy: "{}"\n')
    // (judged by state: the deploy went past the gate's check to its build, which the stand-in fails, so it ends there.
    // Before, the build passed and the deploy went on to drain the fake server's in-flight counter for the default
    // drain bound, 120 s of every run, ticket 181)
    const included = await quietly(bare, ["-L"], "build-fails")
    assert.deepEqual([included.code, included.failure?.kind], [1, "failed"], `past the gate's check, ended at the failed build: ${err.join(" | ")}`)
    assert.ok(calls().some((a) => a[0] === "build") && !calls().some((a) => a[0] === "deploy"), `built, not deployed: ${JSON.stringify(calls())}`)
    const other = await quietly(bare, ["-E", "prod"])
    assert.ok(other.failure?.kind === "gate-default-missing" && err.some((l) => l.includes("environment prod")), err.join(" | "))
  }
  ok("DL10 a manifest (with the files it includes) that gives the deployed environment no default for the deploy gate's secret (shemDeploy) is refused before anything is built: exit 2, gate-default-missing, naming the environment and giving the lines to add")
  {
    // (a first deploy: nothing to drain, the gate written open, then moved to this protocol once its agents are)
    const first = await run()
    assert.deepEqual(writes(first).map((t) => JSON.parse(t)), [{ deployments: {} }, { moved: PROTOCOL, deployments: {} }], JSON.stringify(first.calls))
    // (the deployment's reaper answers this protocol and the gate moved to it: no crossing, the gate written moved)
    // (and decision 674's record: the deployment before it, at its reapers' protocol, and the new one at the protocol
    // its reapers answer once it is current; one Golem no longer lists dropped)
    const same = await run({}, "", { current: 1, more: { FAKE_GATE: JSON.stringify({ protocol: PROTOCOL, text: JSON.stringify({ moved: PROTOCOL, deployments: { 7: PROTOCOL - 1 } }) }) } })
    assert.deepEqual(writes(same).map((t) => JSON.parse(t)), [{ moved: PROTOCOL, deployments: { 1: PROTOCOL } }, { moved: PROTOCOL, deployments: { 1: PROTOCOL, 2: PROTOCOL } }], JSON.stringify(same.calls))
    assert.ok(!same.out.some((l) => /drain/.test(l)), "no drain")
  }
  ok("DL11 the gate's secret is written before every golem deploy: a first deploy writes it open ({}), then { moved } once its agents are; a deploy at the protocol the deployment speaks and was moved to writes { moved } and drains nothing; every write carries the record of each deployment's protocol, the new one's read from its reapers, pruned to the deployments Golem lists (decision 674)")
  {
    // (crossing: a reaper with no gate, code from before it. ShemCounter("b") Suspended, in flight, for good: the drain
    // ends at its bound, naming it, and lifts the gate; nothing deployed)
    const stuck = await run({ drainBound: STUCK_BOUND }, "", { current: 1 })
    assert.deepEqual([stuck.result.code, stuck.result.failure?.kind], [1, "drain-unfinished"], JSON.stringify(stuck.err))
    assert.ok(stuck.err.some((l) => /still in flight: app:main: ShemCounter\("b"\) \(Suspended\), for at least \d+ s/.test(l)), stuck.err.join(" | "))
    assert.ok(stuck.err.some((l) => /longer --drain-bound/.test(l)))
    assert.ok(!stuck.calls.some((a) => a[0] === "deploy"), "golem deploy not run")
    const w = writes(stuck).map((t) => JSON.parse(t))
    assert.ok(w.length >= 2 && w[0].lease === 60_000 && typeof w[0].renewed === "number" && w[0].moved === PROTOCOL - 1, `shut fail closed, moved one below this protocol (decision 674): ${JSON.stringify(w)}`)
    assert.deepEqual(w.at(-1), { deployments: {} }, "lifted as it was, nothing moved")
    // (the same with the counter idle, and the gate moved to an earlier protocol: drained at two quiet looks, deployed,
    // moved, the gate lifted moved to this protocol)
    state.inFlight = "Idle"
    const drained = await run({}, "", { current: 1, more: { FAKE_GATE: JSON.stringify({ protocol: PROTOCOL - 1, text: JSON.stringify({ moved: PROTOCOL - 1 }) }) } })
    state.inFlight = "Suspended"
    assert.ok(drained.out.some((l) => /drained in \d+ ms: nothing in flight at two looks \d+ ms apart/.test(l)), drained.out.join(" | "))
    assert.ok(drained.calls.some((a) => a[0] === "deploy"), "deployed")
    const d = writes(drained).map((t) => JSON.parse(t))
    assert.equal(d[0].moved, PROTOCOL - 1, "the gate shut with moved one below this protocol")
    assert.deepEqual([d.at(-1).moved, d.at(-1).deployments?.[1]], [PROTOCOL, PROTOCOL - 1], `lifted, moved to this protocol, the deployment before recorded: ${[...drained.out, ...drained.err].join(" | ")}`)
    // (the wrapper's flag: --drain-bound taken out of golem's arguments)
    const flagged = await run({ args: ["-L", "--drain-bound", String(FLAGGED_BOUND)] }, "", { current: 1 })
    assert.equal(flagged.result.failure?.kind, "drain-unfinished")
    assert.ok(flagged.err.some((l) => /drain bound \(2 s\)/.test(l)) && !flagged.calls.some((a) => a.includes("--drain-bound")), flagged.err.join(" | "))
  }
  {
    // DL13: a waker held whatever its status: asleep in its `wake` until a timer's time it is Running, and it starts
    // nothing while the gate is shut (`whileGated`); a timer agent Running is counted, as it may be between its gate
    // read and its worker's claim (DG13 run 7, 2026-12-21: two of the G13 actor's wakers, Running, held the drain to its
    // bound)
    state.inFlight = "Idle"
    const moved = { FAKE_GATE: JSON.stringify({ protocol: PROTOCOL - 1, text: JSON.stringify({ moved: PROTOCOL - 1 }) }) }
    state.extra = [{ agentId: { agentId: "ShemWaker(\"w1\")" }, status: "Running", pendingInvocationCount: 2 }, { agentId: { agentId: "ShemWaker(\"w2\")" }, status: "Suspended" }]
    const asleep = await run({}, "", { current: 1, more: moved })
    assert.ok(asleep.out.some((l) => /drained in \d+ ms/.test(l)) && asleep.calls.some((a) => a[0] === "deploy"), [...asleep.out, ...asleep.err].join(" | "))
    state.extra = [{ agentId: { agentId: "ShemFunction(\"timers-0\")" }, status: "Running" }]
    const timer = await run({ drainBound: STUCK_BOUND }, "", { current: 1, more: moved })
    assert.equal(timer.result.failure?.kind, "drain-unfinished", JSON.stringify(timer.err))
    assert.ok(timer.err.some((l) => /still in flight: app:main: ShemFunction\("timers-0"\) \(Running\)/.test(l)), timer.err.join(" | "))
    state.extra = []
    state.inFlight = "Suspended"
  }
  ok("DL13 the drain holds a waker whatever its status (Running, asleep until a timer's time, or with wake-ups queued: the gate holds what it would send), and counts a timer agent Running as in flight")
  ok("DL12 a deploy across Shem's protocol (a reaper of code from before the gate, or one of another protocol) shuts the gate with a lease (since, renewed, lease 60 s) and moved one below its protocol (fail closed, decision 674), and drains: work still in flight at --drain-bound is named with how long it has been in flight, and the deploy ends drain-unfinished (exit 1) before golem deploy, the gate lifted; drained (two quiet looks), it deploys, moves, and lifts the gate moved to its protocol")
  {
    // DL14 (decision 674): rollback() through the deploy's gate. Its crossing read through the current deployment's
    // reapers and the record: one at the same protocol, recorded, drains nothing; one to a deployment not recorded, or
    // recorded at another protocol, shuts the gate fail closed (moved one below the target's protocol; 0 when it is not
    // known), drains, switches, moves and lifts it to the target's protocol once the move has finished, an agent left
    // named (decision 509); a drain unfinished switches nothing; a rerun naming the deployment now current finishes a move left unfinished, and is a usage mistake once it has finished; the record pruned to the deployments Golem lists; a
    // target from before the gate or the actor tag said
    const P = PROTOCOL, wait = (ms) => new Promise((r) => setTimeout(r, ms))
    const rolledGate = async (more, options = {}, current = 2) => {
      state.current = current; state.agentsAt = 3; state.moved = {}; state.updates.length = 0
      writeFileSync(log, "")
      const out = [], err = []
      const r = await rollback({ args: ["-L"], env: env("", more), cwd: work, out: (l) => out.push(l), err: (l) => err.push(l), sleep: wait, bound: 50, ...options })
      return { ...r, out, err, updates: [...state.updates], writes: calls().filter((a) => a[0] === "secret").map((a) => JSON.parse(a[a.indexOf("--value") + 1])) }
    }
    state.inFlight = "Idle"
    const same = await rolledGate(gateAt({ 1: P, 2: P, 7: P }))
    assert.equal(state.current, 1, "switched")
    assert.ok(!same.out.some((l) => /drain|gate shut/.test(l)), `a rollback at the same protocol, recorded, drains nothing: ${same.out.join(" | ")}`)
    assert.deepEqual(same.writes, [{ moved: P, kept: { c1: [3] }, deployments: { 1: P, 2: P } }], "the gate kept moved, the record pruned (7 not listed), and kept the agent left (b, refused, at 3)")
    const unrecorded = await rolledGate(gateAt({ 2: P }))
    assert.ok(unrecorded.err.some((l) => l.includes("WARNING: deployment 1 has no record of its Shem protocol")), unrecorded.err.join(" | "))
    assert.ok(unrecorded.out.some((l) => /drained in \d+ ms/.test(l)), `a target with no record drains: ${unrecorded.out.join(" | ")}`)
    assert.deepEqual([unrecorded.writes[0].lease, unrecorded.writes[0].moved], [60_000, 0], `shut, every reader refused (its protocol not known): ${JSON.stringify(unrecorded.writes)}`)
    assert.deepEqual([unrecorded.code, unrecorded.failure?.kind, unrecorded.writes.at(-1)], [1, "agents-left", { moved: P, kept: { c1: [3] }, deployments: { 1: P, 2: P } }], "the move finished, an agent left named: lifted to the target's protocol, read from its reapers once current")
    // (decision 677: "q", interrupted, its update asked and queued, at revision 4; "b" refused at 3: each kept by the
    // lift, the shut carrying none)
    state.extra = [{ agentId: { agentId: 'ShemCounter("q")' }, status: "Interrupted", componentRevision: 4 }]
    const lower = await rolledGate(gateAt({ 1: P - 1, 2: P }))
    state.extra = []
    assert.deepEqual(lower.writes.at(-1).kept, { c1: [3, 4] }, `the lift keeps every agent the move left off the target, queued (q, at 4) or refused (b, at 3): ${JSON.stringify(lower.writes)}`)
    assert.ok(lower.writes.slice(0, -1).every((w) => w.kept === undefined), `a shut carries no kept: ${JSON.stringify(lower.writes)}`)
    assert.ok(lower.out.some((l) => /a change of Shem's protocol \(deployment 1 speaks Shem protocol \d+, the current one \d+\)/.test(l)), lower.out.join(" | "))
    assert.deepEqual([lower.writes[0].moved, lower.writes.at(-1).moved, state.current], [P - 2, P - 1, 1], `shut at moved ${P - 2}, lifted to ${P - 1}: ${JSON.stringify(lower.writes)}`)
    const gatesFirst = lower.out.findIndex((l) => /drained in/.test(l)), switched = lower.out.findIndex((l) => /deployment 1 is current/.test(l))
    assert.ok(gatesFirst >= 0 && gatesFirst < switched, "drained before the switch")
    // (a rerun of a rollback whose process died after its switch: deployment 1 current, its move unfinished, `moved`
    // below its recorded protocol. Named, it is finished without a switch; once finished, naming it is a mistake)
    const rerun = await rolledGate(gateAt({ 1: P - 1, 2: P }, P - 2, P - 1), { to: 1 }, 1)
    assert.ok(rerun.out.some((l) => /its move not finished .*: finishing it/.test(l)) && rerun.out.some((l) => /drained in/.test(l)) && !rerun.out.some((l) => /switching environment/.test(l)), `the rerun finishes the move: ${[...rerun.out, ...rerun.err].join(" | ")}`)
    assert.deepEqual([rerun.writes[0].moved, rerun.writes.at(-1).moved, state.current, rerun.updates.length], [P - 2, P - 1, 1, 2], `shut, moved, lifted: ${JSON.stringify(rerun.writes)}`)
    const finished = await rolledGate(gateAt({ 1: P - 1, 2: P }, P - 1, P - 1), { to: 1 }, 1)
    assert.deepEqual([finished.code, finished.failure?.kind, finished.updates.length], [2, "mistake", 0], "the current deployment, its move finished: a usage mistake")
    state.inFlight = "Suspended"
    const stuck = await rolledGate(gateAt({ 1: P - 1, 2: P }), { drainBound: STUCK_BOUND })
    assert.deepEqual([stuck.code, stuck.failure?.kind, stuck.deployment, state.current], [1, "drain-unfinished", null, 2], `nothing switched: ${stuck.err.join(" | ")}`)
    assert.ok(stuck.err.some((l) => /still in flight: app:main: ShemCounter\("b"\) \(Suspended\)/.test(l)) && stuck.err.some((l) => /Nothing switched; the gate lifted. Run the rollback again with a longer --drain-bound/.test(l)), stuck.err.join(" | "))
    assert.deepEqual(stuck.writes.at(-1), { moved: P, deployments: { 1: P - 1, 2: P } }, "lifted as it was")
    state.inFlight = "Idle"
    state.types = [{ agentType: { type_name: "ShemCounter", methods: [{ name: "deliver", description: "Deliver one Shem wire" }] } }]
    const old = await rolledGate(gateAt({ 1: P, 2: P }))
    assert.ok(old.err.some((l) => l.includes("WARNING: deployment 1's code is from before the deploy gate")) && old.err.some((l) => l.includes("WARNING: deployment 1's code is from before the actor tag")), old.err.join(" | "))
    state.types = [{ agentType: { type_name: "ShemReaper", methods: [{ name: "reap" }, { name: "gate" }] } }]
    const tagged = await rolledGate(gateAt({ 1: P, 2: P }))
    assert.ok(!tagged.err.some((l) => l.includes("WARNING")), tagged.err.join(" | "))
    state.types = []
    state.inFlight = "Suspended"
    state.current = 2
  }
  ok("DL14 rollback() crosses Shem's protocol through the deploy's gate (decision 674): at the same protocol, recorded, it drains nothing; to a deployment not recorded, or recorded at another protocol, it shuts the gate fail closed, drains before the switch, and lifts it to the target's protocol once the move has finished (an agent left named); a drain unfinished switches nothing; a rerun naming the deployment now current finishes a move left unfinished, and is a usage mistake once it has finished; the record pruned to the deployments Golem lists; a target from before the gate or the actor tag said")
} finally {
  rest.close()
  rmSync(work, { recursive: true, force: true })
}

if (process.argv.includes("--mutants")) {
  // (kept-excludes-queued, decision 677: update-agents.mjs's `behind` with the agents it failed or held alone; the
  // live harness, scripts/receipt-retention-mutants.mjs, has the same pair)
  const KEPT_QUEUED_FROM = "    for (const a of old.filter((a) => !applied.has(a.name) && !already.includes(a.name))) behind.push("
  const KEPT_QUEUED_TO = "    for (const a of old.filter((a) => left.some((l) => l.agent === a.name) || held.some((h) => h.startsWith(`${a.name} `)))) behind.push("
  const MUTANTS = [{
    name: "rollback-inspect-bare",
    from: 'a.agent, "inspect", ...envelope({})]',
    to: 'a.agent, "inspect"]',
    // (DL8's assertion that the moved actor's inspect carries the envelope)
    dl: "DL8",
    // (its exact set, recorded by a run of this script, ticket 181)
    exact: ["DL8", "DL9", "DL10", "DL11", "DL13", "DL12", "DL14"],
    caughtBy: "the moved actor asked for its inspection, enveloped (decision 566)"
  }, {
    // (decision 674: a rollback that crosses no gate, as before it)
    name: "rollback-skips-drain",
    from: "    const crossing = !skipAgentUpdates && (crosses || resuming)\n",
    to: "    const crossing = false\n",
    dl: "DL14",
    // (its exact set, recorded by a run of this script, ticket 181)
    exact: ["DL14"],
    caughtBy: "a target with no record drains"
  }, {
    // (decision 674: the rerun of a rollback that died after its switch refused, as before it)
    name: "rollback-rerun-refused",
    from: "    const resuming = target.revision === current.revision\n",
    to: "    const resuming = target.revision === current.revision\n    if (resuming) return failed(2, \"mistake\", `deployment ${target.revision} is the current one`)\n",
    dl: "DL14",
    // (its exact set, recorded by a run of this script, ticket 181)
    exact: ["DL14"],
    caughtBy: "the rerun finishes the move"
  }, {
    // (decision 677: a rollback's lift that keeps no agent left off its target, the move's `behind` not written)
    name: "kept-unwritten",
    from: "      keptAfter = keptFrom(moved.behind)\n      if (crossing) liftTo = toProtocol\n",
    to: "      if (crossing) liftTo = toProtocol\n",
    dl: "DL14",
    // (its exact set, recorded by a run of this script, ticket 181)
    exact: ["DL14"],
    // (the first lift after a move DL14 reads: the rollback at the same protocol's)
    caughtBy: "and kept the agent left (b, refused, at 3)"
  }, {
    // (decision 677: the move's `behind` without the agents it queued, mid-invocation: those it failed or held alone)
    name: "kept-excludes-queued",
    file: "update-agents.mjs",
    from: KEPT_QUEUED_FROM,
    to: KEPT_QUEUED_TO,
    dl: "DL14",
    // (its exact set, recorded by a run of this script, ticket 181)
    exact: ["DL14"],
    caughtBy: "the lift keeps every agent the move left off the target"
  }]
  const lab = mkdtempSync(join(tmpdir(), "shem-golem-deploy-lib-mutants-"))
  /** The checks a run passed, by name (`DL14`), in its order. */
  const names = (stdout) => stdout.split("\n").filter((l) => /^ok - DL\d+ /.test(l)).map((l) => l.split(" ")[2])
  let failed = false
  /** This script, run against a copy of the library whose deploy.mjs is `text`: its status and output. */
  const against = async (name, text, file = "deploy.mjs") => {
    const dir = join(lab, name)
    for (const f of [...JSON.parse(readFileSync(join(here, "package.json"), "utf8")).files, "package.json"])
      cpSync(join(here, f), join(dir, f), { recursive: true })
    symlinkSync(join(here, "node_modules"), join(dir, "node_modules"))
    writeFileSync(join(dir, file), text)
    const r = await node([fileURLToPath(import.meta.url)], { cwd: here, env: { ...process.env, SHEM_DEPLOY_LIB_MODULE: join(dir, "deploy.mjs") } })
    return { ...r, said: r.stdout + r.stderr }
  }
  try {
    const source = readFileSync(join(here, "deploy.mjs"), "utf8")
    const control = await against("control", source)
    if (control.status !== 0 || !control.stdout.includes("ok - DL8 ") || !control.stdout.includes("ok - DL14 ")) {
      console.log(`harness error - deploy-lib mutants: the control (the library copied, unmutated) did not pass DL8 and DL14: ${control.said.slice(-600)}`)
      process.exit(2)
    }
    console.log("ok - deploy-lib mutants control: the copied library passes DL1 to DL14")
    for (const m of MUTANTS) {
      // (a mutant of deploy.mjs, or of another file of the library, `file`)
      const file = m.file ?? "deploy.mjs", text = file === "deploy.mjs" ? source : readFileSync(join(here, file), "utf8")
      if (text.split(m.from).length !== 2) { console.log(`harness error - deploy-lib mutant ${m.name}: its target is not found once in ${file}`); process.exit(2) }
      const r = await against(m.name, text.replace(m.from, m.to), file)
      // (its exact set, ticket 171: the checks the control passed that its run did not, the one that failed and those
      // after it, which a failed assertion leaves unrun; a mutant with none recorded prints the set to paste)
      const set = names(control.stdout).filter((n) => !names(r.stdout).includes(n))
      const caught = r.status !== 0 && !r.stdout.includes(`ok - ${m.dl} `) && r.said.includes(m.caughtBy)
      if (caught && m.exact === undefined) { failed = true; console.log(`not ok - deploy-lib mutant ${m.name} caught by ${m.dl}, but no exact set is recorded: paste exact: ${JSON.stringify(set)}`) }
      else if (caught && JSON.stringify(set) === JSON.stringify(m.exact)) console.log(`ok - deploy-lib mutant ${m.name} caught by ${m.dl}, failing exactly ${set.join(", ")}`)
      else if (caught) { failed = true; console.log(`not ok - deploy-lib mutant ${m.name}: caught by ${m.dl}, but failing ${set.join(", ") || "none"}, not exactly ${m.exact.join(", ")}`) }
      else { failed = true; console.log(`not ok - deploy-lib mutant ${m.name}: ${r.status === 0 ? "not caught" : `caught, but not by ${m.dl}'s assertion (${m.caughtBy}): ${r.said.slice(-600)}`}`) }
    }
  } finally {
    rmSync(lab, { recursive: true, force: true })
  }
  if (failed) process.exit(1)
}
