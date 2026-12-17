// `shem restart <actor> <key> [--crash] -L` (ticket 72) against a local Golem server with this app deployed: the
// one-actor form's pass-through to the Golem CLI on the actor's agent (`ShemTurnonce("<key>")`, shem-golem's README).
// - restart-actor-idle: a `turnonce` whose turn has ended (its agent idle) restarted, with and without --crash: each
//   exits 0 printing `"cut": false`, with the note that Golem cut nothing (Golem ignores an interruption or simulated
//   crash of an idle agent, README, Golem 1.6.1). This also checks the agent id shem builds (golem accepts it) and
//   that `golem agent get --format json`'s status is read (an idle agent is not taken as running).
// - restart-actor-mid-turn: a `turnonce`'s first turn (a spin of about 3 s with no host call, src/app.ts) restarted
//   while seen running, without --crash (`golem agent interrupt`, then `resume`): exit 0 with `"cut": true`; its caller
//   over the router still hears 1 (one run), and its count is 1.
// Not run by test.sh or the parallel run yet (ticket 72, written without a Golem slot): run it on its own server.
//   node scripts/restart-actor.mjs <run>
// SHEM_GOLEM_HTTP and SHEM_GOLEM_API_URL (required: scripts/env.mjs), SHEM_GOLEM_DEPLOY_ARGS (default -L).
import { need } from "./env.mjs"
import { execFile, execFileSync } from "node:child_process"
import { fileURLToPath } from "node:url"

const run = process.argv[2] ?? String(Date.now())
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const where = (process.env.SHEM_GOLEM_DEPLOY_ARGS ?? "-L").split(" ").filter(Boolean)
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const comp = execFileSync("golem", ["component", "get", ...where, "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
const main = JSON.parse(comp.slice(comp.indexOf("{"))).componentId
const bin = fileURLToPath(new URL("../node_modules/shem/bin/shem.mjs", import.meta.url))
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
const keyOf = (which) => `arg:{"run":"${run}-${which}"}`
const agentOf = (key) => `ShemTurnonce("${key.replace(/"/g, '\\"')}")`
const call = async (key, method, bound) => {
  const r = await fetch(`${base}/turnonce/${encodeURIComponent(key)}/${method}`, { method: "POST", signal: AbortSignal.timeout(bound) })
  const text = await r.text()
  return { status: r.status, value: Number(text), text }
}

await check("restart-actor-idle", async () => {
  const key = keyOf("idle")
  const first = await call(key, "bump", 120_000)
  if (first.status !== 200 || first.value !== 1) throw new Error(`the first bump answered ${first.status} ${first.text.slice(0, 200)}`)
  for (const crash of [true, false]) {
    const r = await restart(["turnonce", key, ...(crash ? ["--crash"] : [])])
    const o = (() => { try { return JSON.parse(r.out) } catch { return undefined } })()
    if (r.code !== 0 || o?.restarted !== true || o.cut !== false || o.crash !== crash || o.actor !== "turnonce" || o.key !== key)
      throw new Error(`restart${crash ? " --crash" : ""} of an idle agent: exit ${r.code}, stdout ${r.out.slice(0, 300)}, stderr ${r.err.slice(0, 300)}`)
    if (!/^shem: note: the agent was [a-z]+; Golem cut nothing/m.test(r.err)) throw new Error(`no note that Golem cut nothing: ${r.err.slice(0, 300)}`)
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
