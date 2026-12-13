// Finding 10 (g2): two triggered runs wait inside their invocations; only the first is crashed. The server-wide restart
// count rises, so the old proof (that count rising while a case runs) holds for the second, uncrashed run too; the new
// proof (an `Interrupted` entry in the agent's own oplog) holds for neither (a crash leaves none), and for an interrupt
// holds only for the agent interrupted.
import { execFileSync } from "node:child_process"
const tag = `f10-${Date.now()}`
const api = "http://localhost:19881", base = "http://localhost:19006/shem"
const H = { authorization: "Bearer <token>" }
const A = ["-A", "<scratch>/app6/golem.yaml", "-E", "g2"]
const comp = execFileSync("golem", ["component", "get", ...A, "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
const main = JSON.parse(comp.slice(comp.indexOf("{"))).componentId
const oplog = async (n) => { const all = []; for (let from = 1; ;) { const j = await (await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(n)}/oplog?count=200&from=${from}`, { headers: H })).json(); all.push(...(j.entries ?? [])); if (!j.next || (j.entries ?? []).length === 0) return all; from = j.next.nextOplogIndex } }
const restarts = async () => Number(/^golem_agent_resource_release_seconds_count\{cause="restart",origin="accepted_stop",outcome="released",stage="primary_execution_stopped"\} (\d+)/m.exec(await (await fetch(`${api}/metrics`)).text())?.[1] ?? 0)
const log = (run) => { const o = execFileSync("golem", ["agent", "invoke", ...A, "--format", "json", `TriggerLog("${run}")`, "list"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(JSON.parse(o.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))).resultJson.value.value) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const runs = [`${tag}-a`, `${tag}-b`]
for (const run of runs) await (await fetch(`${base}/later/${encodeURIComponent("arg:")}/plan`, { method: "POST", body: JSON.stringify({ run, n: 1, delay: 500, wait: 4000 }) })).text()
const workers = []
for (const run of runs) { let es = []; for (let i = 0; i < 40 && es.length === 0; i++) { await sleep(250); es = log(run) } workers.push(es[0].agent) }
const r0 = await restarts()
execFileSync("golem", ["agent", "simulate-crash", ...A, workers[0]], { encoding: "utf8" })
await sleep(1500)
const r1 = await restarts()
for (const run of runs) for (let i = 0; i < 60 && !log(run).some((e) => e.done); i++) await sleep(500)
const interrupted = async (w) => (await oplog(w)).some((e) => e.entry.type === "Interrupted")
console.log(`crashed ${workers[0]}; not crashed ${workers[1]}`)
console.log(`server restart count ${r0} -> ${r1}: the old proof holds for the crashed run: ${r1 > r0}; for the run not crashed: ${r1 > r0}`)
console.log(`Interrupted entry in its own oplog: crashed run ${await interrupted(workers[0])}, run not crashed ${await interrupted(workers[1])}`)
