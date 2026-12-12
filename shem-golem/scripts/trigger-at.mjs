// Ticket 14: a function's `triggerAt` (`Fn.client(F).triggerAt`), called from a function running in a worker agent,
// is kept as a Golem scheduled invocation, as memory and SQLite keep it in their store: it runs at its time after its
// caller's agent has gone (deleted once it answered), once, with its key, through the function's implementation (one
// built only inside the caller's Layer); and a run that crashes is carried on by Golem until it ends, with its key.
// Before the fix it ran in its caller's agent, a fiber sleeping there, and was lost with it.
// Run by test.sh: node scripts/trigger-at.mjs <run> <component id>. Prints `ok - <name>` or `not ok - <name>: ...`.
import { execFileSync } from "node:child_process"

const [run, component] = process.argv.slice(2)
const base = "http://localhost:9006/shem"
const api = (process.env.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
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
  if (early.length !== 0) throw new Error(`ran before its time: ${JSON.stringify(early)}`)
  if (Date.now() - started > 8500) throw new Error("too slow to check before its time")
  await until("it did not run", 25000, async () => log("a").some((e) => e.done))
  await sleep(4000)
  const es = log("a")
  if (Date.now() - started < 9000) throw new Error("ran before its time")
  if (es.length !== 2 || es[0].done || !es[1].done || es.some((e) => e.n !== 1 || e.key !== `tk-${run}-a-1`)) throw new Error(`ran otherwise than once with its key: ${JSON.stringify(es)}`)
  if (!es[0].agent.startsWith("ShemFunction(") || es[0].agent === caller) throw new Error(`ran in ${es[0].agent}, its caller's agent ${caller}`)
})

/** How many agents the server has stopped to restart them (its /metrics, server-wide): a simulated crash that lands
 *  adds one; one Golem ignores (it does so for an idle agent) adds none. The agent's oplog records neither. */
const restarts = async () => {
  const m = await (await fetch(`${api}/metrics`, { signal: AbortSignal.timeout(10_000) })).text()
  return Number(/^golem_agent_resource_release_seconds_count\{cause="restart",origin="accepted_stop",outcome="released",stage="primary_execution_stopped"\} (\d+)/m.exec(m)?.[1] ?? 0)
}

// a run that crashes is carried on (Golem recovers its worker), to its end, with its key, once; the crash lands while
// the run waits (4 s) inside its invocation, and is seen to have stopped an agent (the server's restart count)
await check("trigger-at-crash", async () => {
  await plan("b", 2, 500, 4000)
  await until("it did not start", 20000, async () => log("b").length > 0)
  const [first] = log("b")
  const before = await restarts()
  execFileSync("golem", ["agent", "simulate-crash", "-L", first.agent], { encoding: "utf8" })
  await until("the crash stopped no agent (the server's restart count did not move)", 5000, async () => (await restarts()) > before)
  await until("it did not end after a crash", 30000, async () => log("b").some((e) => e.done))
  await sleep(3000)
  const es = log("b")
  const done = es.filter((e) => e.done)
  if (done.length !== 1 || es.some((e) => e.n !== 2 || e.key !== `tk-${run}-b-2` || e.agent !== first.agent)) throw new Error(`a crashed run did not end once with its key: ${JSON.stringify(es)}`)
})
process.exit(failed ? 1 : 0)
