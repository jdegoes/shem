// The server scripts/deploy.mjs deploys to, from its environment (pure; scripts/own-server-check.mjs checks it). Used
// directly (`npm run deploy`), with none of its variables set, it is the developer's own local server, Golem's
// default http://localhost:9881, a supported path. Under the test harness (SHEM_GOLEM_HARNESS=1, set by
// scripts/golem-server.mjs) every variable must be set, and none may name the main local server's ports (9881, 9006,
// 9007): a check never deploys there. Either way, never a mix of set and unset: some calls would go to one server
// and the rest to another (the coordinator's ruling on ticket 32's merge, 2026-12-17).
const DEFAULT = "http://localhost:9881", DEFAULT_PORTS = [9881, 9006, 9007]
/** Golem's REST API for this script's own calls; the URL the agents get for theirs; the CLI's built-in local
 *  profile's. Each by its variable. */
export const DEPLOY_VARIABLES = ["SHEM_GOLEM_API_URL", "SHEM_GOLEM_AGENT_API_URL", "GOLEM_BUILTIN_LOCAL_URL"]
const portOf = (url) => { try { const u = new URL(url); return Number(u.port || (u.protocol === "https:" ? 443 : 80)) } catch { return NaN } }
/** `{ api, agentApi, cli }`, or `{ refused }` with why. */
export const deployServer = (env) => {
  const set = DEPLOY_VARIABLES.filter((k) => env[k] !== undefined && env[k] !== "")
  const harness = env.SHEM_GOLEM_HARNESS === "1"
  if (harness && set.length < DEPLOY_VARIABLES.length)
    return { refused: `under the test harness, ${DEPLOY_VARIABLES.filter((k) => !set.includes(k)).join(", ")} not set: a check deploys only to its own server` }
  if (harness) for (const k of DEPLOY_VARIABLES) if (DEFAULT_PORTS.includes(portOf(env[k])))
    return { refused: `under the test harness, ${k} (${env[k]}) names the main local server's port: a check never deploys there` }
  if (set.length > 0 && set.length < DEPLOY_VARIABLES.length)
    return { refused: `${set.join(", ")} set but ${DEPLOY_VARIABLES.filter((k) => !set.includes(k)).join(", ")} not: set all of them (one server) or none (the local server, ${DEFAULT})` }
  return set.length === 0 ? { api: DEFAULT, agentApi: DEFAULT, cli: DEFAULT }
    : { api: env.SHEM_GOLEM_API_URL.replace(/\/+$/, ""), agentApi: env.SHEM_GOLEM_AGENT_API_URL, cli: env.GOLEM_BUILTIN_LOCAL_URL.replace(/\/+$/, "") }
}
