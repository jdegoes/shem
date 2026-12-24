// Moves the Shem agents of the components named to their current revisions: shem-golem's deploy library's step 5
// (update-agents.mjs, which says how), run on its own.
//   node scripts/update-agents.mjs [--only helpers|pool] <component id> [...]   (`--only`: Shem's helper agents alone,
//   or its pool inboxes alone, update-agents.mjs's `ONLY`, for a check that leaves the rest behind; SHEM_GOLEM_API_URL, required: no fallback to the main local
//   server's port, as scripts/env.mjs has it; SHEM_GOLEM_API_TOKEN)
// Exits non-zero if any update was refused or failed.
import { need } from "./env.mjs"
import { componentsFor, updateAgents } from "../update-agents.mjs"

const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
// (the local server's well-known admin token, public, as the other scripts have it; elsewhere, a token from a secret)
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const rest = async (path, init = {}) => {
  const r = await fetch(`${api}/v1/${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(30_000) })
  const text = await r.text()
  if (!r.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${r.status} ${text.slice(0, 300)}`)
  return text === "" ? undefined : JSON.parse(text)
}
const args = process.argv.slice(2)
const only = args[0] === "--only" ? args[1] : undefined
const ids = only === undefined ? args : args.slice(2)
if (ids.length === 0 || (args[0] === "--only" && only === undefined)) { console.error("usage: node scripts/update-agents.mjs [--only helpers|pool] <component id> [...]"); process.exit(2) }
const components = await componentsFor(rest, ids)
const { clean } = await updateAgents({ rest, say: (s) => console.log(`shem-golem update-agents: ${s}`), components, ...(only === undefined ? {} : { only }) })
process.exit(clean ? 0 : 1)
