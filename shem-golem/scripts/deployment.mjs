// The local environment's current deployment revision, for test.sh's roll back and forward (`golem deploy --revision`):
//   node scripts/deployment.mjs
import { execFileSync } from "node:child_process"

const api = (process.env.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const out = execFileSync("golem", ["component", "get", "-L", "shemgolem:effect-main", "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
const env = JSON.parse(out.slice(out.indexOf("{"))).environmentId
const r = await fetch(`${api}/v1/envs/${env}`, { headers: { authorization: `Bearer ${token}` } })
const revision = (await r.json())?.currentDeployment?.deploymentRevision
if (r.status !== 200 || typeof revision !== "number") { console.error(`no current deployment of environment ${env}: ${r.status}`); process.exit(1) }
console.log(revision)
