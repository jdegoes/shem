// `shem restart <actor> <key> [--crash] -L` (ticket 72) against a local Golem server with this app deployed: the
// one-actor form's pass-through to the Golem CLI on the actor's agent (`ShemTurnonce("<key>")`, shem-golem's README).
// - restart-actor-idle: a `turnonce` whose turn has ended (its agent idle) restarted, with and without --crash. Without
//   it: exit 0 printing `"cut": false`, with the note that Golem's oplog records no interruption (`cut` is read from
//   the agent's oplog after the command, decision 708: Golem drops an interrupt of an idle agent and records nothing).
//   With it: `"cut": null` and the note that Golem keeps no record of a simulated crash (G70). This also checks the
//   agent id shem builds (golem accepts it). Mutant `cut-pre-read` (the cut from a status read before the command) is
//   caught by the --crash round's boolean. An actor's answer
//   does not mean its invocation has ended: it sends its end mid-invocation, and the invocation's tail (its success
//   stored, its snapshot) comes after, so a restart right after the answer may find it Running and cut that tail
//   (`"cut": true`, the guide says so). The check's premise, that the agent is idle, is waited for, not assumed: before
//   each restart its status is read through the REST API until Idle, within IDLE_BOUND (a status read in this check
//   only, never in Shem's code), and the check fails by name if it never is.
// - restart-actor-mid-turn: a `turnonce`'s first turn (a spin of about 3 s with no host call, src/app.ts) restarted
//   while seen running, without --crash (`golem agent interrupt`, then `resume`): exit 0 with `"cut": true`; its caller
//   over the router still hears 1 (one run), and its count is 1.
// In test.sh's shared part (S7), after mcp-url; on its own:
//   node scripts/restart-actor.mjs <run>
// SHEM_GOLEM_HTTP and SHEM_GOLEM_API_URL (required: scripts/env.mjs), SHEM_GOLEM_DEPLOY_ARGS (default -L).
import { need } from "./env.mjs"
import { execFile, execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import { followLog, ownSignal } from "./creations.mjs"
import { routeOwn } from "./route-own.mjs"
// (router requests bounded net of Golem's creation of their own agents: ticket 494, scripts/route-own.mjs)
followLog()

const run = process.argv[2] ?? String(Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const where = (process.env.SHEM_GOLEM_DEPLOY_ARGS ?? "-L").split(" ").filter(Boolean)
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const comp = execFileSync("golem", ["component", "get", ...where, "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
const main = JSON.parse(comp.slice(comp.indexOf("{"))).componentId
const bin = fileURLToPath(new URL("../../shem/bin/shem.mjs", import.meta.url))
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
/** `shem restart ...` (yes: a non-local environment is this script's to restart): its exit code, stdout and stderr. */
const restart = (args) => new Promise((resolve) => execFile(process.execPath, [bin, "restart", ...args, ...where, "--yes"], { encoding: "utf8", timeout: 180_000 },
  (e, out, err) => resolve({ code: e === null ? 0 : (e.code ?? -1), out: out.trim(), err: err.trim() })))
/** Whether `agent` is seen running (its status through the REST API, looked at every 50 ms) before `until`. */
const seenRunning = async (agent, until) => {
  for (; Date.now() < until; await sleep(50)) {
    const m = await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(agent)}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) })
    if (m.status === 200 && (await m.json()).status === "Running") return true
  }
  return false
}
/** How long the idle check waits for its agent to be seen Idle before each restart (ms). */
const IDLE_BOUND = 30_000
/** `agent`'s status, read through the REST API every 50 ms until it is Idle or `until` passes: the last one read. */
const seenIdle = async (agent, until) => {
  let last
  for (; Date.now() < until; await sleep(50)) {
    const m = await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(agent)}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(10_000) })
    last = m.status === 200 ? (await m.json()).status : `HTTP ${m.status}`
    if (last === "Idle") return { idle: true, last }
  }
  return { idle: false, last }
}
const keyOf = (which) => `arg:{"run":"${run}-${which}"}`
const agentOf = (key) => `ShemTurnonce("${key.replace(/"/g, '\\"')}")`
const call = async (key, method, bound) => {
  const r = await fetch(`${base}/turnonce/${encodeURIComponent(key)}/${method}`, { method: "POST", signal: ownSignal(bound, routeOwn(`${base}/turnonce/${encodeURIComponent(key)}/${method}`)) })
  const text = await r.text()
  return { status: r.status, value: Number(text), text }
}

await check("restart-actor-idle", async () => {
  const key = keyOf("idle")
  const first = await call(key, "bump", 120_000)
  if (first.status !== 200 || first.value !== 1) throw new Error(`the first bump answered ${first.status} ${first.text.slice(0, 200)}`)
  for (const crash of [true, false]) {
    // (the premise: its turn's invocation ended, not only answered)
    const idle = await seenIdle(agentOf(key), Date.now() + IDLE_BOUND)
    if (!idle.idle) throw new Error(`the premise: ${agentOf(key)} was never seen Idle within ${IDLE_BOUND} ms after its answer (last status ${idle.last})`)
    const r = await restart(["turnonce", key, ...(crash ? ["--crash"] : [])])
    const o = (() => { try { return JSON.parse(r.out) } catch { return undefined } })()
    if (r.code !== 0 || o?.restarted !== true || o.cut !== (crash ? null : false) || o.crash !== crash || o.actor !== "turnonce" || o.key !== key)
      throw new Error(`restart${crash ? " --crash" : ""} of an idle agent: exit ${r.code}, stdout ${r.out.slice(0, 300)}, stderr ${r.err.slice(0, 300)}`)
    const note = crash ? /^shem: note: Golem keeps no record of a simulated crash/m : /^shem: note: Golem's oplog records no interruption/m
    if (!note.test(r.err)) throw new Error(`no note ${crash ? "that Golem keeps no record of a simulated crash" : "that Golem's oplog records no interruption"}: ${r.err.slice(0, 300)}`)
  }
  const n = await call(key, "count", 120_000)
  if (n.status !== 200 || n.value !== 1) throw new Error(`its count after the restarts is ${n.status} ${n.text.slice(0, 200)}, not 1`)
})

await check("restart-actor-mid-turn", async () => {
  const key = keyOf("mid"), agent = agentOf(key)
  const answer = call(key, "bump", 180_000).catch((e) => ({ status: 0, value: NaN, text: String(e?.message ?? e) }))
  if (!(await seenRunning(agent, Date.now() + 60_000))) throw new Error(`${agent} was never seen running`)
  const r = await restart(["turnonce", key])
  const o = (() => { try { return JSON.parse(r.out) } catch { return undefined } })()
  const wrong = []
  if (r.code !== 0 || o?.restarted !== true || o.cut !== true) wrong.push(`restart mid-turn: exit ${r.code}, stdout ${r.out.slice(0, 300)}, stderr ${r.err.slice(0, 300)}`)
  const got = await answer
  if (got.status !== 200 || got.value !== 1) wrong.push(`its caller heard ${got.status} ${got.text.slice(0, 200)}, not one run's 1`)
  const n = await call(key, "count", 120_000)
  if (n.status !== 200 || n.value !== 1) wrong.push(`its count is ${n.status} ${n.text.slice(0, 200)}, not 1`)
  if (wrong.length > 0) throw new Error(wrong.join("; "))
})
process.exit(failed ? 1 : 0)
