// What a simulated crash that lands leaves on the agent itself (g2): a triggered run (`later.plan`, n 2, wait 4 s inside
// its invocation) is crashed while it waits; its metadata read before, just after and at the end; its oplog; the
// server's restart count before and after; and when, so the server log can be read for its id.
//   node crash-probe.mjs <tag> [crash|none]
import { execFileSync } from "node:child_process"
const [tag, how = "crash"] = process.argv.slice(2)
const api = "http://localhost:19881", base = "http://localhost:19006/shem"
const H = { authorization: "Bearer <token>" }
const A = ["-A", "<copy of this app>/golem.yaml", "-E", "g2"]
const comp = execFileSync("golem", ["component", "get", ...A, "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
const main = JSON.parse(comp.slice(comp.indexOf("{"))).componentId
const meta = async (n) => (await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(n)}`, { headers: H })).json()
const oplog = async (n) => { const all = []; for (let from = 1; ;) { const j = await (await fetch(`${api}/v1/components/${main}/workers/${encodeURIComponent(n)}/oplog?count=200&from=${from}`, { headers: H })).json(); all.push(...(j.entries ?? [])); if (!j.next || (j.entries ?? []).length === 0) return all; from = j.next.nextOplogIndex } }
const restarts = async () => Number(/^golem_agent_resource_release_seconds_count\{cause="restart",origin="accepted_stop",outcome="released",stage="primary_execution_stopped"\} (\d+)/m.exec(await (await fetch(`${api}/metrics`)).text())?.[1] ?? 0)
const log = () => { const o = execFileSync("golem", ["agent", "invoke", ...A, "--format", "json", `TriggerLog("${tag}-b")`, "list"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(JSON.parse(o.split("\n").find((l) => l.includes('"$type":"agent.invoke"'))).resultJson.value.value) }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
await (await fetch(`${base}/later/${encodeURIComponent("arg:")}/plan`, { method: "POST", body: JSON.stringify({ run: `${tag}-b`, n: 2, delay: 500, wait: 4000 }) })).text()
let es = []
for (let i = 0; i < 40 && es.length === 0; i++) { await sleep(500); es = log() }
const worker = es[0].agent
const before = await meta(worker), r0 = await restarts()
const at = new Date().toISOString()
if (how === "crash") execFileSync("golem", ["agent", "simulate-crash", ...A, worker], { encoding: "utf8" })
await sleep(1500)
const after = await meta(worker), r1 = await restarts()
for (let i = 0; i < 60 && !log().some((e) => e.done); i++) await sleep(500)
await sleep(1000)
const end = await meta(worker).catch(() => undefined)
const entries = await oplog(worker).catch(() => [])
const pick = (m) => m && ({ status: m.status, fp: m.fingerprint, retry: m.retryCount, last: m.lastOplogIndex, mem: m.totalLinearMemorySize, lastError: m.lastError, skipped: m.skippedRegions, deleted: m.deletedRegions, exported: m.exportedResourceInstances })
console.log(JSON.stringify({ worker, at, how, restarts: [r0, r1], before: pick(before), after: pick(after), end: pick(end) }, null, 1))
console.log(entries.map((e) => `${e.oplogIndex} ${e.entry.timestamp.slice(11, 23)} ${e.entry.type} ${e.entry.functionName ?? e.entry.methodName ?? ""}`).join("\n"))
