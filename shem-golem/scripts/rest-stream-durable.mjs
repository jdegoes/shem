// rest-stream-durable (a probe, ticket 32's G39 follow-up, not a check): whether Golem's REST `agents/invoke-agent`
// refuses a streaming method on a durable agent with no Shem code (`StreamProbe`, src/stream-probe.ts) as it refuses
// one on Shem's ephemeral waiter ("Streaming agent methods require an attached invocation session"). It invokes
// `lines` (3 lines) by REST in `await` and `trigger` modes, and by `golem agent invoke`, and prints each answer.
//   node scripts/rest-stream-durable.mjs <run>
import { need } from "./env.mjs"
import { execFileSync } from "node:child_process"

const run = process.argv[2] ?? String(Date.now())
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const rest = async (path, body) => {
  const r = await fetch(`${api}/v1/${path}`, { method: body ? "POST" : "GET", headers: { authorization: `Bearer ${token}`, ...(body ? { "content-type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(60_000) })
  return { status: r.status, text: await r.text() }
}
const component = (() => { const o = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }); return JSON.parse(o.slice(o.indexOf("{"))) })()
const envName = JSON.parse((await rest(`envs/${component.environmentId}`)).text).name
const call = (mode) => rest("agents/invoke-agent", { appName: "shemgolem", envName, agentTypeName: "StreamProbe", mode, methodName: "lines",
  parameters: { kind: "record", value: { fields: [{ kind: "string", value: `rsd-${run}` }] } },
  methodParameters: { kind: "record", value: { fields: [{ kind: "f64", value: 3 }] } } })
for (const mode of ["await", "trigger"]) {
  const r = await call(mode)
  console.log(`# rest-stream-durable: REST ${mode}: ${r.status} ${r.text.slice(0, 400)}`)
}
try {
  const out = execFileSync("golem", ["agent", "invoke", "-L", `StreamProbe("rsd-${run}")`, "lines", "3"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 60_000 })
  console.log(`# rest-stream-durable: CLI invoke: ${out.slice(-400).replace(/\n/g, " | ")}`)
} catch (e) { console.log(`# rest-stream-durable: CLI invoke failed: ${String(e.stderr || e.stdout || e.message).slice(-400).replace(/\n/g, " | ")}`) }
