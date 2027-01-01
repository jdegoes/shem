// The server a script talks to, from its environment: scripts/golem-server.mjs sets each for the throwaway server it
// starts (npm test, npm run properties, npm run test:parallel). A script run without one fails at once instead of
// falling back to the main local server's ports (9881, 9006) or macOS's default data directory: a check that reached
// the developer's server would make agents there, and a sweep would delete them.
import { readFileSync } from "node:fs"

export const need = (name) => {
  const v = process.env[name]
  if (v === undefined || v === "") {
    console.error(`not ok - ${name} is not set: run this through scripts/golem-server.mjs (npm test), which starts a Golem server of its own and sets it`)
    process.exit(2)
  }
  return v
}

/** The Golem this repository is written and tested for (decision 515): scripts/golem-version.mjs runs
 *  ~/.tmp/shem-golem-<this>/bin/golem (or GOLEM_BIN) and refuses a binary that says another version. */
export const GOLEM_VERSION = "1.6.5"

/** The server's process group (its pid, read fresh from SHEM_GOLEM_SERVER_PID_FILE, which golem-server.mjs sets), or
 *  undefined: what ticket 405's planted slow machine stops (shem/test-clock's `stall(point, serverGroup())`). */
export const serverGroup = () => {
  const f = process.env.SHEM_GOLEM_SERVER_PID_FILE
  if (!f) return undefined
  try { const n = Number(readFileSync(f, "utf8").trim()); return n > 0 ? n : undefined } catch { return undefined }
}

/** The main local server's ports (Golem's defaults, the developer's own server): never a check's. */
export const DEFAULT_PORTS = [9881, 9006, 9007]
/** A URL no server answers (port 1): what a child Golem CLI gets for its built-in local profile when no throwaway
 *  server is named, so a `golem ... -L` there fails at once instead of falling back to the default 9881. */
export const NO_SERVER = "http://127.0.0.1:1"
/** The server variables golem-server.mjs sets for its throwaway server. */
export const SERVER_VARIABLES = ["GOLEM_BUILTIN_LOCAL_URL", "SHEM_GOLEM_API_URL", "SHEM_GOLEM_AGENT_API_URL", "SHEM_GOLEM_HTTP"]
/** A URL's port (its scheme's default if it names none), NaN for no URL. */
export const portOf = (url) => { try { const u = new URL(url); return Number(u.port || (u.protocol === "https:" ? 443 : 80)) } catch { return NaN } }
/** What is wrong with a check's server variables (`env`): one that names the main local server's port. (Not
 *  whether they name one server: deploy-check points SHEM_GOLEM_API_URL at proxies of its own.) */
export const serverRefusal = (env = process.env) => {
  for (const k of SERVER_VARIABLES) if (env[k] && DEFAULT_PORTS.includes(portOf(env[k]))) return `${k} (${env[k]}) names the main local server's port: a check never talks to it`
  return undefined
}
// (on import: a script that talks to Golem refuses the main local server's ports, and a Golem CLI it runs without a
// throwaway server named gets NO_SERVER, not Golem's default 9881; scripts/own-server-check.mjs checks every script
// that runs the CLI imports this)
{
  const why = serverRefusal()
  if (why !== undefined) { console.error(`not ok - ${why}: run this through scripts/golem-server.mjs (npm test)`); process.exit(2) }
  if (!process.env.GOLEM_BUILTIN_LOCAL_URL) process.env.GOLEM_BUILTIN_LOCAL_URL = NO_SERVER
}
