// The local environment's current deployment revision, for test.sh's roll back and forward (`golem deploy --revision`):
// shem-golem's deploy library's `currentDeployment` (deploy.mjs), on this run's server.
//   node scripts/deployment.mjs
import { need } from "./env.mjs"
import { currentDeployment } from "../deploy.mjs"

need("SHEM_GOLEM_API_URL")
try {
  const { environment, deployment } = await currentDeployment({ args: ["-L"] })
  if (deployment === undefined) { console.error(`no current deployment of environment ${environment}`); process.exit(1) }
  console.log(deployment)
} catch (e) { console.error(`no current deployment: ${String(e?.message ?? e).split("\n")[0]}`); process.exit(1) }
