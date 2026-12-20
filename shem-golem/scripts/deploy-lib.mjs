// shem-golem's deploy library (`shem-golem/deploy`, deploy.mjs; ticket 76) without a Golem server: `deploy()` against
// a `golem` of this script's own on PATH and a stand-in for Golem's REST API, for what the library adds to the script
// it was: its typed result (the deployment, each component's revision, the agents moved and those left behind), the
// exit codes it ends with (3 for an application that did not start, without waiting for its load, and for a server not
// reached; 130 stopped), Golem's own lines given to `golemOutput`, and the wrappers (`npm run deploy`'s
// scripts/deploy.mjs, scripts/deployment.mjs) over it. Golem's own part (the hold, the switch back and forward, the
// loads) is checked on a server by deploy-check and scripts/cli-deploy.mjs. In test.sh's setup part.
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { createServer } from "node:http"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { currentDeployment, deploy, deployments, DID_NOT_START, HistoryError, installedSdk, rollback, SUPPORTED_SDK } from "../deploy.mjs"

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
const state = { current: undefined, updates: [], refuse: false, agentsAt: 2, moved: {} }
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
    if (url === "/v1/envs/E/deployments/2/components") return send(200, { values: [{ componentName: "app:main", revision: 3, id: "c1" }] })
    if (url === "/v1/envs/E/deployments/1/components") return send(200, { values: [{ componentName: "app:main", revision: 2, id: "c1" }] })
    if (url === "/v1/envs/E/deployments") return send(200, { values: [
      { environmentId: "E", revision: 1, version: "0.0.1", deploymentHash: "h1" },
      { environmentId: "E", revision: 2, version: "", deploymentHash: "h2" }] })
    if (url === "/v1/components/c1/workers/find") return send(200, { workers: [
      { agentId: { agentId: "ShemCounter(\"a\")" }, componentRevision: state.agentsAt, status: "Idle" },
      { agentId: { agentId: "ShemCounter(\"b\")" }, componentRevision: state.agentsAt, status: "Suspended" }] })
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
  if (fake === "sdk-moved") {
    const { mkdirSync, writeFileSync } = await import("node:fs")
    mkdirSync("node_modules/@golemcloud/effect-golem", { recursive: true })
    writeFileSync("node_modules/@golemcloud/effect-golem/package.json", JSON.stringify({ name: "@golemcloud/effect-golem", version: "9.9.9" }))
  }
  process.exit(0)
}
if (args[0] === "deploy") {
  console.log("Deploying app (Golem's own output)")
  if (fake === "unreachable") { console.error("error: error sending request for url (" + process.env.GOLEM_BUILTIN_LOCAL_URL + "/v1/envs): tcp connect error: Connection refused (os error 61)"); process.exit(1) }
  if (fake === "build-did-not-start") { console.error("error: component build failed: Error: shem: ${DID_NOT_START}: the Layer failed at pre-initialization"); process.exit(1) }
  await fetch(process.env.SHEM_GOLEM_API_URL + "/__deployed", { method: "POST" })
  process.exit(0)
}
if (has("agent-type", "list")) {
  console.log(JSON.stringify({ agentTypes: [
    { agentType: { type_name: "ShemReaper", mode: "Ephemeral", description: "", methods: [{ name: "reap" }, { name: "revision" }, { name: "pool" }] }, implementedBy: { componentName: "app:main", componentRevision: 3 } },
    { agentType: { type_name: "ShemCounter", mode: "Durable", description: "", methods: [{ name: "deliver" }, { name: "exists" }, { name: "waiting" }] }, implementedBy: { componentName: "app:main", componentRevision: 3 } }] }))
  process.exit(0)
}
if (has("agent", "invoke")) {
  if (fake === "did-not-start") { console.error("error: invocation failed: agent initialization failed: Error: shem: ${DID_NOT_START}: the Layer failed: boom"); process.exit(1) }
  const method = args.at(-1)
  if (method === "inspect" && fake === "inspect-fails") { console.error("error: invocation failed: a reason"); process.exit(1) }
  // (inspect: ShemCounter("a") unreadable with FAKE=undecodable)
  const inspected = fake === "undecodable" && args.includes('ShemCounter("a")')
    ? { actor: "Counter", key: "a", turn: 3, readable: false, reason: "Counter a: its state does not decode under the current Schemas: a reason" }
    : { actor: "Counter", key: "a", turn: 3, readable: true }
  console.log(JSON.stringify({ type: "agent.invoke", resultJson: { value: { value: method === "revision" ? "3" : method === "inspect" ? JSON.stringify(inspected) : 0 } } }))
  process.exit(0)
}
console.error("the stand-in golem has no " + args.join(" ")); process.exit(2)
`)
chmodSync(join(bin, "golem"), 0o755)
const env = (fake = "") => ({ ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE: fake, FAKE_LOG: log, SHEM_GOLEM_API_URL: api, SHEM_GOLEM_AGENT_API_URL: api })
const calls = () => readFileSync(log, "utf8").trim().split("\n").filter((l) => l !== "").map((l) => JSON.parse(l))
/** One deploy, from a fresh environment (no deployment yet): its result, its lines and the golem calls it made. */
const run = async (options = {}, fake = "") => {
  state.current = undefined
  state.updates = []
  writeFileSync(log, "")
  const out = [], err = [], golem = []
  const t0 = Date.now()
  const result = await deploy({ args: ["-L"], cwd: work, env: env(fake), out: (l) => out.push(l), err: (l) => err.push(l), golemOutput: (l) => golem.push(l), ...options })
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
  assert.ok(first.err.some((l) => l.startsWith("shem-golem update-agents: app:main: refused: ShemCounter(\"b\"): ")), "the refusal said on err")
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
  const rolled = async (options, fake = "") => {
    state.current = 2; state.agentsAt = 3; state.moved = {}; state.updates.length = 0
    writeFileSync(log, "")
    const out = [], err = []
    const r = await rollback({ args: ["-L"], env: env(fake), cwd: work, out: (l) => out.push(l), err: (l) => err.push(l), sleep: async () => {}, bound: 50, ...options })
    return { ...r, out, err, golem: calls(), updates: [...state.updates] }
  }
  const back = await rolled({})
  assert.equal(state.current, 1, "deployment 1 current")
  assert.deepEqual([back.deployment?.revision, back.previous?.revision], [1, 2])
  assert.deepEqual(back.updates, ['ShemCounter("a")', 'ShemCounter("b")'], "both agents, above the revision, asked to move back")
  assert.deepEqual(state.moved, { 'ShemCounter("a")': 2 }, "a manual update to revision 2")
  assert.deepEqual(back.golem.filter((a) => a.includes("inspect")), [["agent", "invoke", "-L", "--no-stream", "--format", "json", 'ShemCounter("a")', "inspect"]], "the moved actor asked for its inspection; b, left, not")
  assert.deepEqual([back.code, back.failure?.kind, back.agents.failed.map((f) => f.agent), back.agents.undecodable], [1, "agents-left", ['ShemCounter("b")'], []], "b refused: exit 1, named")
  assert.ok(back.out.some((l) => /app:main: 2 Shem agents off \(2 above it\) revision 2/.test(l)), back.out.join("\n"))
  const bad = await rolled({}, "undecodable")
  assert.deepEqual([bad.code, bad.failure?.kind, bad.agents.undecodable], [1, "undecodable", [{ component: "app:main", agent: 'ShemCounter("a")', actor: "Counter", key: "a", reason: "Counter a: its state does not decode under the current Schemas: a reason" }]], "the undecodable actor named")
  assert.ok(bad.err.some((l) => l.startsWith('shem-golem rollback: app:main: ShemCounter("a") is not hosted: its state does not decode')), bad.err.join("\n"))
  const silent = await rolled({}, "inspect-fails")
  assert.deepEqual([silent.code, silent.agents.failed.map((f) => f.agent)], [1, ['ShemCounter("b")', 'ShemCounter("a")']], "an actor that does not answer: in failed")
  const left = await rolled({ skipAgentUpdates: true })
  assert.deepEqual([left.code, left.updates, left.agents.skipped, state.current], [0, [], true, 1], "--skip-agent-updates: switched, nothing moved")
  const mistakes = [await rolled({ to: 2 }), await rolled({ to: 7 })]
  assert.deepEqual(mistakes.map((m) => [m.code, m.failure?.kind, m.updates.length]), [[2, "mistake", 0], [2, "mistake", 0]], "the current one, or none: a usage mistake")
  state.current = 2

  state.current = 2
  ok("DL8 rollback(): makes the deployment before the current one current, moves each Shem agent above its revision back with a manual update (one refused: exit 1, named), asks each moved actor's inspect and names each whose state that code cannot read in agents.undecodable (exit 1) or that does not answer in agents.failed; --skip-agent-updates moves nothing; the current deployment or none named is a usage mistake")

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
} finally {
  rest.close()
  rmSync(work, { recursive: true, force: true })
}
