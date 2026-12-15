// Ticket 14: a function's `triggerAt` (`Fn.client(F).triggerAt`), called from a function running in a worker agent,
// is kept as a Golem scheduled invocation, as memory and SQLite keep it in their store: it runs at its time after its
// caller's agent has gone (deleted once it answered), once, with its key, through the function's implementation (one
// built only inside the caller's Layer); and a run whose worker loses its instance mid-run (interrupted and resumed, proven by its own oplog) is carried on by Golem until it ends, with its key.
// Before the fix it ran in its caller's agent, a fiber sleeping there, and was lost with it.
// Run by test.sh: node scripts/trigger-at.mjs <run> <component id>. Prints `ok - <name>` or `not ok - <name>: ...`.
import { need } from "./env.mjs"
import { execFileSync } from "node:child_process"

const [run, component] = process.argv.slice(2)
const base = `${need("SHEM_GOLEM_HTTP").replace(/\/+$/, "")}/shem`
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let failed = false
const check = async (name, f) => {
  try { await f(); console.log(`ok - ${name}`) }
  catch (e) { failed = true; console.log(`not ok - ${name}: ${String(e?.message ?? e).split("\n").join(" ")}`) }
}
/** `later.plan` through the router: the worker agent `plan` ran in. */
const plan = async (tag, n, delay, wait) => {
  const r = await fetch(`${base}/later/${encodeURIComponent("arg:")}/plan`, { method: "POST", body: JSON.stringify({ run: `${run}-${tag}`, n, delay, wait }) })
  const text = await r.text()
  if (r.status !== 200) throw new Error(`plan answered ${r.status}: ${text}`)
  return JSON.parse(text)
}
/** What the triggered function's runs reported to `TriggerLog(<run>-<tag>)`. */
const log = (tag) => {
  const out = execFileSync("golem", ["agent", "invoke", "-L", "--format", "json", `TriggerLog("${run}-${tag}")`, "list"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
  const line = out.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))
  if (line === undefined) throw new Error(`no result in: ${out.slice(0, 300)}`)
  return JSON.parse(JSON.parse(line).resultJson.value.value)
}
/** Whether a Golem agent exists, through Golem's REST API. */
const exists = async (agent) => {
  const r = await fetch(`${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}`, { headers: { authorization: `Bearer ${token}` } })
  await r.text()
  return r.status !== 404
}
const until = async (what, ms, f) => {
  const deadline = Date.now() + ms
  while (!(await f())) { if (Date.now() > deadline) throw new Error(`${what}, after ${ms} ms`); await sleep(500) }
}

// runs once, with its key, at its time, after the agent that triggered it was deleted
await check("trigger-at-kept", async () => {
  const started = Date.now()
  const caller = await plan("a", 1, 9000, 0)
  if (!caller.startsWith("ShemFunction(")) throw new Error(`plan answered ${caller}`)
  await until(`its caller's agent ${caller} was not deleted`, 8000, async () => !(await exists(caller)))
  const early = log("a")
  // (a log read that ended past its time says nothing of a run before it: seen beside a CPU hog, 2026-12-14, a run at
  // its time taken for one before it, its caller's deletion and the read slow)
  const checked = Date.now() - started
  if (checked > 8500) throw new Error(`too slow to check before its time: its log read ${checked} ms after the plan was asked for, its time 9000 ms after (a bound for a server running nothing else)`)
  if (early.length !== 0) throw new Error(`ran before its time: ${JSON.stringify(early)}`)
  await until("it did not run", 25000, async () => log("a").some((e) => e.done))
  await sleep(4000)
  const es = log("a")
  if (Date.now() - started < 9000) throw new Error("ran before its time")
  if (es.length !== 2 || es[0].done || !es[1].done || es.some((e) => e.n !== 1 || e.key !== `tk-${run}-a-1`)) throw new Error(`ran otherwise than once with its key: ${JSON.stringify(es)}`)
  if (!es[0].agent.startsWith("ShemFunction(") || es[0].agent === caller) throw new Error(`ran in ${es[0].agent}, its caller's agent ${caller}`)
})

/** The worker agent's REST path. */
const workerPath = (agent) => `${api}/v1/components/${component}/workers/${encodeURIComponent(agent)}`
const auth = { authorization: `Bearer ${token}` }
/** Whether the agent's own oplog holds an `Interrupted` entry at or after `since`. */
const interruptedSince = async (agent, since) => {
  for (let from = 1; ;) {
    const r = await fetch(`${workerPath(agent)}/oplog?count=200&from=${from}`, { headers: auth, signal: AbortSignal.timeout(10_000) }).catch(() => undefined)
    if (r?.status !== 200) return false
    const j = await r.json()
    if (j.entries.some((e) => e.entry.type === "Interrupted" && Date.parse(e.entry.timestamp) >= since)) return true
    if (!j.next || j.entries.length === 0) return false
    from = j.next.nextOplogIndex
  }
}

// a run whose worker loses its instance mid-run is carried on (Golem recovers it from its oplog), to its end, with its
// key, once. The worker is interrupted while the run waits (4 s) inside its invocation, proven by an `Interrupted`
// entry in its own oplog, and resumed at once: Golem drops the agent's instance and recovers it as after a crash. A
// simulated crash (`golem agent simulate-crash`) is not used: it leaves nothing on the agent that shows it landed (its
// oplog and metadata are the same with and without one, and Golem ignores one on an idle agent), and the server's
// restart count it was proven by before is the whole server's, not this agent's (the fifth audit)
await check("trigger-at-crash", async () => {
  await plan("b", 2, 500, 4000)
  await until("it did not start", 20000, async () => log("b").length > 0)
  const [first] = log("b")
  const at = Date.now()
  const hit = await fetch(`${workerPath(first.agent)}/interrupt`, { method: "POST", headers: auth, signal: AbortSignal.timeout(10_000) })
  if (hit.status !== 200) throw new Error(`its interrupt answered ${hit.status}: ${(await hit.text()).slice(0, 200)}`)
  await until("the interrupt did not land on the worker (no Interrupted entry in its oplog)", 5000, () => interruptedSince(first.agent, at - 50))
  const back = await fetch(`${workerPath(first.agent)}/resume`, { method: "POST", headers: auth, signal: AbortSignal.timeout(10_000) })
  if (back.status !== 200) throw new Error(`its resume answered ${back.status}: ${(await back.text()).slice(0, 200)}`)
  await until("it did not end after its worker was interrupted and resumed", 30000, async () => log("b").some((e) => e.done))
  await sleep(3000)
  const es = log("b")
  const done = es.filter((e) => e.done)
  if (done.length !== 1 || es.some((e) => e.n !== 2 || e.key !== `tk-${run}-b-2` || e.agent !== first.agent)) throw new Error(`a crashed run did not end once with its key: ${JSON.stringify(es)}`)
})
process.exit(failed ? 1 : 0)
