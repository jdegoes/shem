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
//                 S1's update is applied before its next message (DG5), S2's before its scheduled call (DG6);
//                 the running function call is left on its code (DG7); the kept function call runs on the new code
//                 (DG9); S1, updated, triggers the caller, so its card came with its code (DG10); and every actor is
//                 moved by the deploy, which says in how long (DG11).
//   dropped       a field removed without a transform: A is not hosted (DG1: its calls and its open invocations'
//                 receipts end Unavailable, naming its state), its snapshot left as it was.
//   droppedFixed  the field removed with a transform: A is hosted again, its state as before the refused deploy (DG2);
//                 E, untouched since v1, runs the new code with its state, its open hold ended by the new code and its
//                 open watch going on under it, its elements from both codes (DG3).
//   removed       `hold` removed: B's open invocation of it, and H's request of it by an actor, end Unavailable "no such
//                 method hold", and so does a new call of it from a caller with the earlier definition over HTTP
//                 (DG4); the rest of B goes on.
//   compatible    again, with `--skip-agent-updates`, the agents' REST API behind a proxy that refuses the reads of the
//                 environment: a router that cannot read the current deployment does not serve an agent behind it,
//                 but reads again while its time allows, then refuses (503, `Unavailable` `NotMoved`, not run); with
//                 the reads answered, the agent is moved and served, the refused call not run (DG13).
//   v1            put back (the version the rest of the suite runs), whatever this script's end, with
//                 `--skip-agent-updates`: the deploy says it skipped the step, and the agents stay on the revision
//                 before (DG8).
//
// Each version's cards are made (`npm run cards`) and written into golem.yaml before its build, and golem.yaml is put
// back as it was at the end.
//   node scripts/deploys.mjs <run>
// Prints `ok - <name>` or `not ok - <name>: ...`; exits non-zero on any failure.
import { need } from "./env.mjs"
import assert from "node:assert/strict"
import { spawn, spawnSync } from "node:child_process"
import { readFileSync, renameSync, writeFileSync } from "node:fs"
import { Effect, Layer } from "effect"
import * as Ch from "effect/Channel"
import { Actor, Fn, Http, Invocation, ShemProvider } from "shem"

const run = process.argv[2] ?? String(Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
// (the local server's well-known admin token, public, as the other scripts have it)
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const { Counter, CounterLess, Holder, F1, describe } = await import("../src/deploys-app.ts")
const versionFile = new URL("../src/deploys-version.ts", import.meta.url)
const dir = new URL("..", import.meta.url).pathname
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
/** Deploys version `v` (its cards made and written into golem.yaml first; `flags`, more of deploy.mjs's; `env`, more of
 *  its environment), and returns what its deploy said of step 5, and when it began. */
const deploy = (v, flags = [], env = {}) => {
  writeFileSync(versionFile, versionText(v))
  const t = Date.now()
  const cards = spawnSync("npm", ["run", "cards", "--silent"], { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 })
  if (cards.status !== 0 || !cards.stdout.startsWith("agents:")) throw new Error(`${v}: npm run cards exited ${cards.status}: ${(cards.stderr || cards.stdout).slice(-600)}`)
  writeYaml(yaml.slice(0, yaml.indexOf("\nagents:\n") + 1) + cards.stdout)
  const said = []
  for (const [cmd, args] of [["golem", ["build", "-Y"]], ["node", ["scripts/deploy.mjs", "-L", ...flags]]]) {
    const r = spawnSync(cmd, args, { cwd: dir, encoding: "utf8", maxBuffer: 64 * 1024 * 1024, env: { ...process.env, ...env } })
    if (r.status !== 0) throw new Error(`${v}: ${cmd} ${args.join(" ")} exited ${r.status}: ${(r.stderr || r.stdout).slice(-600)}`)
    if (cmd === "node") for (const l of `${r.stdout}\n${r.stderr}`.split("\n")) if (/update-agents|Shem agents below|agent updates skipped/.test(l)) { said.push(l); console.log(`# ${l}`) }
  }
  console.log(`# ${v} deployed in ${Date.now() - t} ms`)
  return { said, at: t }
}
// ---- Golem's own view of an agent, through its REST API (never `golem agent list`)
/** The main component: its id and current revision. */
const mainComponent = async () => {
  const out = spawnSync("golem", ["component", "list", "-L", "--format", "json"], { cwd: dir, encoding: "utf8" }).stdout
  const env = JSON.parse(out.slice(out.indexOf("{"))).components?.[0]?.environmentId
  const d = (await rest(`envs/${env}`)).currentDeployment.deploymentRevision
  const c = (await rest(`envs/${env}/deployments/${d}/components`)).values.find((x) => x.componentName === "shemgolem:effect-main")
  return { id: c.id, revision: Number(c.revision) }
}
const agentName = (type, key) => `${type}(${JSON.stringify(`arg:${JSON.stringify(key)}`)})`
const dplName = (k) => agentName("ShemDpl", id(k))
const meta = async (component, name) => { try { return await rest(`components/${component}/workers/${encodeURIComponent(name)}`) } catch (e) { if (/: 404 /.test(e.message)) return undefined; throw e } }
const oplog = async (component, name) => {
  const all = []
  for (let from = 1; ;) {
    const j = await rest(`components/${component}/workers/${encodeURIComponent(name)}/oplog?count=200&from=${from}`)
    all.push(...(j.entries ?? []))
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
const interrupt = (component, name) => rest(`components/${component}/workers/${encodeURIComponent(name)}/interrupt?recovery-immediately=false`, { method: "POST" })
const BULK = 40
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

const DG13 = "DG13 a router that cannot read the current deployment does not serve an agent behind it: it reads again, then refuses, Unavailable, not run"
/** Golem's REST API behind a local proxy (scripts/rest-proxy.mjs, a process of its own: this script's event loop waits
 *  on each deploy), which refuses the environment's reads while failing. */
const envProxy = async () => {
  const child = spawn("node", [`${dir}scripts/rest-proxy.mjs`, api], { stdio: ["pipe", "pipe", "inherit"] })
  const port = await new Promise((resolve, reject) => {
    child.stdout.once("data", (d) => resolve(Number(String(d).trim())))
    child.once("exit", (code) => reject(new Error(`rest-proxy.mjs exited ${code}`)))
  })
  const url = `http://127.0.0.1:${port}`
  const control = (path, method = "POST") => fetch(`${url}/__proxy/${path}`, { method }).then((r) => r.text())
  return { url, fail: () => control("fail"), pass: () => control("pass"), refused: async () => Number(await control("refused", "GET")) }
}
/** DG13 (`Now`: the definition of the version deployed when it begins, under which its actor takes a state). */
const dg13 = async (Now) => {
  // DG13: the agents' REST API behind a proxy of this script's, which refuses the reads of the environment while
  // `failEnv` (the router reads the current deployment so, `deployed` in src/shem-golem.ts)
  const proxy = await envProxy()
  try {
    await go(Actor.client(Now)(id("r")).add({ by: 2 }), [Now])
    deploy("compatible", ["--skip-agent-updates"], { SHEM_GOLEM_AGENT_API_URL: proxy.url })
    await check(DG13, async () => {
      const now = await mainComponent()
      const r0 = await meta(now.id, dplName("r"))
      assert.ok(r0 !== undefined && Number(r0.componentRevision) < now.revision, `the control: its agent behind the router (r${r0?.componentRevision}, current ${now.revision})`)
      await proxy.fail()
      const t = Date.now()
      const refused = await go(Effect.map(Effect.exit(within(Actor.client(Counter)(id("r")).add({ by: 1 }), 59)), describe))
      const took = Date.now() - t
      assert.match(refused, /^unavailable \(not run\): \S+ runs revision \d+, earlier than this router's \d+, and its component's current deployment could not be read/, `refused, not run: ${refused}`)
      const refusedReads = await proxy.refused()
      assert.ok(refusedReads >= 2, `the read tried again (${refusedReads} refused)`)
      assert.ok(took < 59_000, `within Golem's 60 s (${took} ms)`)
      const r1 = await meta(now.id, dplName("r"))
      assert.equal(Number(r1.componentRevision), Number(r0.componentRevision), "the agent not moved")
      await proxy.pass()
      assert.equal(await go(within(Actor.client(Counter)(id("r")).get())), 2, "the refused call did not run; with the read answered, the agent is moved and served")
      const r2 = await meta(now.id, dplName("r"))
      assert.equal(Number(r2.componentRevision), now.revision, "moved to the current revision")
    })
  } finally {
    // (the proxy kept until this script ends: the movers made through it delete themselves through it, REAP_DELAY on)
    await proxy.pass()
  }
}
const DG12 = "DG12 an actor refuses a helper's wake-up of another Shem protocol, and says so; one of its own protocol it takes"
/** DG12: an old helper's wake-up (decision 409's extension 9, `PROTOCOL` in src/shem-golem.ts). */
const dg12 = async () => {
  await go(Actor.client(Counter)(id("t")).add({ by: 1 }))
  const since = Date.now()
  // (a waker's wake-up as a helper of another Shem sends it, then one of this Shem's, straight to the actor's agent)
  for (const p of [0, undefined, 1]) {
    const wire = JSON.stringify({ t: "~tick", at: Date.now(), ...(p === undefined ? {} : { p }) })
    const r = spawnSync("golem", ["agent", "invoke", "-L", dplName("t"), "deliver", JSON.stringify(wire)], { cwd: dir, encoding: "utf8" })
    if (r.status !== 0) throw new Error(`golem agent invoke deliver exited ${r.status}: ${(r.stderr || r.stdout).slice(-400)}`)
  }
  const logs = (await oplog(before.id, dplName("t"))).filter((e) => Date.parse(e.entry.timestamp) >= since && e.entry.type === "Log").map((e) => JSON.stringify(e.entry))
  const said = (what) => logs.filter((l) => l.includes(`refused a ~tick from a helper of Shem's Golem protocol ${what}, not 1`) && l.includes("nothing of it is acted on")).length
  assert.equal(said("0"), 1, `the wake-up of protocol 0 not refused and said: ${logs.join(" | ").slice(0, 600)}`)
  assert.equal(said("before 1"), 1, "the wake-up of no protocol (a Shem before it) not refused and said")
  assert.equal(logs.filter((l) => l.includes("refused a")).length, 2, "its own protocol's wake-up refused too")
  assert.equal(await go(within(Actor.client(Counter)(id("t")).get())), 1, "the actor goes on")
}
let opened, before, compat, functionsBefore = new Map(), keptFn = [], runningFn = [], dueS2, dueC
// (`SHEM_GOLEM_DEPLOYS_ONLY=DG12`: that check alone, with no deploy, to look at it or at a mutant)
if (process.env.SHEM_GOLEM_DEPLOYS_ONLY === "DG12") {
  before = await mainComponent()
  await check(DG12, dg12)
  process.exit(failed ? 1 : 0)
}
// (`SHEM_GOLEM_DEPLOYS_ONLY=DG13`: that check alone, over v1 deployed: one deploy for it, and v1 put back)
if (process.env.SHEM_GOLEM_DEPLOYS_ONLY === "DG13") {
  before = await mainComponent()
  try { await dg13(Counter) } catch (e) { failed = true; console.log(`not ok - deploys: ${String(e?.message ?? e).split("\n")[0]}`) }
  try { deploy("v1", ["--skip-agent-updates"]) } catch (e) { failed = true; console.log(`not ok - deploys-restored: ${String(e?.message ?? e).split("\n")[0]}`) }
  writeYaml(yaml)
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
    yield* Effect.forEach(Array.from({ length: BULK }, (_, i) => i), (i) => Actor.client(Counter)(id(`n${i}`)).add({ by: 1 }), { concurrency: 8 })
    return open
  }))
  // S2's `add` kept for a time after the next deploy (its build and deploy take 20 s to 40 s here), and the function
  // calls: one left running, one kept for that time
  dueS2 = Date.now() + 120_000
  dueC = dueS2
  for (const w of await agents(before.id)) if (w.agentId.agentId.startsWith("ShemFunction(")) functionsBefore.set(w.agentId.agentId, w.status)
  await go(Effect.gen(function* () {
    yield* Actor.client(Counter)(id("s2")).add.triggerAt(new Date(dueS2), { by: 1 })
    yield* Fn.client(F1).trigger({ v: `b-${run}` })
  }), [Counter], [F1])
  for (let t = Date.now(); runningFn.length === 0 && Date.now() - t < 30_000; await sleep(500))
    runningFn = (await agents(before.id)).filter((w) => w.agentId.agentId.startsWith("ShemFunction(") && !functionsBefore.has(w.agentId.agentId)).map((w) => w.agentId.agentId)
  for (const n of runningFn) functionsBefore.set(n, "running")
  await go(Fn.client(F1).triggerAt(new Date(dueC), { v: `c-${run}` }), [], [F1])
  await sleep(2000)
  keptFn = (await agents(before.id)).filter((w) => w.agentId.agentId.startsWith("ShemFunction(") && !functionsBefore.has(w.agentId.agentId)).map((w) => `${w.agentId.agentId} ${w.status} r${w.componentRevision}`)
  console.log(`# v1: the running function call's worker: ${runningFn.join(", ") || "none found"}; the kept call's: ${keptFn.join(", ") || "none yet (made at its time)"}`)
  console.log("# v1: work left open")

  await check(DG12, dg12)

  compat = deploy("compatible")
  const now = await mainComponent()
  await check("DG11 every actor agent is moved by the deploy, and the deploy says how many and in how long", async () => {
    const line = compat.said.find((l) => /shemgolem:effect-main: \d+ Shem agents below/.test(l))
    assert.ok(line, `the deploy said nothing of the main component's agents: ${compat.said.join(" | ")}`)
    const [, below, asked] = line.match(/(\d+) Shem agents below revision \d+; (\d+) updates asked/).map(Number)
    const left = Number(line.match(/(\d+) running function calls left/)?.[1] ?? 0)
    assert.ok(below >= BULK + 6 && asked + left === below, line)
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
  await check("DG6 a queued update is applied before the agent's scheduled call: an actor's triggerAt kept across the deploy runs on the new code", async () => {
    while (Date.now() < dueS2 + 15_000) await sleep(1000)
    const m = await meta(now.id, dplName("s2"))
    assert.equal(Number(m?.componentRevision), now.revision, `not moved by its scheduled call (${m?.status})`)
    const o = updatedBeforeInvoked(await oplog(now.id, dplName("s2")), compat.at)
    assert.ok(o.invokedAfter, `its scheduled call did not run after the update: ${o.types.join(" ")}`)
    console.log(`# DG6: ${o.types.join(" ")}`)
    assert.equal(await go(within(Actor.client(Counter)(id("s2")).get())), 6, "its scheduled add applied once")
  })
  await check("DG7 a function call running at a deploy is left on the code it began with, and the deploy says so", async () => {
    assert.ok(runningFn.length === 1, `the running call's worker was not found before the deploy: ${runningFn.join(", ")}`)
    const m = await meta(now.id, runningFn[0])
    assert.ok(m !== undefined, "the running call's worker is gone")
    assert.equal(Number(m.componentRevision), before.revision, `the running call's worker was moved (${m.status}, r${m.componentRevision}): its run replayed on the new code`)
    assert.ok(compat.said.some((l) => /running function calls left to finish on their code/.test(l)), `the deploy did not say it left it: ${compat.said.join(" | ")}`)
    console.log(`# DG7: ${runningFn[0]} ${m.status} r${m.componentRevision}`)
  })
  await check("DG9 a function call kept for later by triggerAt runs on the code current at its time", async () => {
    while (Date.now() < dueC + 15_000) await sleep(1000)
    // (v1's F never ends: a worker of it still running on v1's revision is one that ran the old code)
    const old = (await agents(now.id)).filter((w) => w.agentId.agentId.startsWith("ShemFunction(") && !runningFn.includes(w.agentId.agentId)
      && Number(w.componentRevision) < now.revision && /^(Running|Suspended)$/.test(w.status))
    assert.deepEqual(old.map((w) => `${w.agentId.agentId} ${w.status} r${w.componentRevision}`), [], "a kept call ran on the old code")
    const failedOnes = (await agents(now.id)).filter((w) => w.agentId.agentId.startsWith("ShemFunction(") && w.status === "Failed")
    assert.deepEqual(failedOnes.map((w) => w.agentId.agentId), [], "a function worker failed")
    console.log(`# DG9: the kept call's worker before the deploy: ${keptFn.join(", ") || "none (made at its time)"}`)
  })

  deploy("dropped")
  await check("DG1 a field removed without a transform: the actor is not hosted; its calls and open invocations end Unavailable", () => go(Effect.gen(function* () {
    const c = Actor.client(Counter)(id("a"))
    assert.match(describe(yield* Effect.exit(within(c.get()))), /^unavailable \(not run\): its state does not decode under the current Schemas/, "a call")
    assert.match((yield* within(attached(Counter, opened.a.hold))).end, /^unavailable \(ran\): its state does not decode/, "its open invocation's receipt")
    const w = yield* within(attached(Counter, opened.a.watch))
    assert.deepEqual(w.elements, [1]); assert.match(w.end, /^unavailable \(ran\): its state does not decode/, "its open stream's receipt")
  })))

  deploy("droppedFixed")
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

  deploy("removed")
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

  await dg13(CounterLess)
} catch (e) {
  failed = true
  console.log(`not ok - deploys: ${String(e?.message ?? e).split("\n").slice(0, 6).join(" ")}`)
} finally {
  let restored
  try { restored = deploy("v1", ["--skip-agent-updates"]) } catch (e) { failed = true; console.log(`not ok - deploys-restored: v1 not deployed back: ${String(e?.message ?? e).split("\n")[0]}`) }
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
