// Moves the Shem agents of the components named to their current revisions: shem-golem's deploy library's step 5
// (update-agents.mjs, which says how), run on its own.
//   node scripts/update-agents.mjs <component id> [...]   (SHEM_GOLEM_API_URL, required: no fallback to the main local
//   server's port, as scripts/env.mjs has it; SHEM_GOLEM_API_TOKEN)
// Exits non-zero if any update was refused or failed.
import { need } from "./env.mjs"
import { updateAgents } from "../update-agents.mjs"

const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
// (the local server's well-known admin token, public, as the other scripts have it; elsewhere, a token from a secret)
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const rest = async (path, init = {}) => {
  const r = await fetch(`${api}/v1/${path}`, { ...init, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, signal: AbortSignal.timeout(30_000) })
  const text = await r.text()
  if (!r.ok) throw new Error(`${init.method ?? "GET"} ${path}: ${r.status} ${text.slice(0, 300)}`)
  return text === "" ? undefined : JSON.parse(text)
}
const ids = process.argv.slice(2)
if (ids.length === 0) { console.error("usage: node scripts/update-agents.mjs <component id> [...]"); process.exit(2) }
const components = []
for (const id of ids) {
  const c = await rest(`components/${id}`)
  const meta = await rest(`components/${id}/revisions/${c.revision}`)
  components.push({ name: c.componentName ?? id, id, revision: c.revision, types: (meta?.metadata?.agentTypes ?? []).map((t) => ({ ...t, type_name: t.type_name ?? t.typeName })) })
}
const { clean } = await updateAgents({ rest, say: (s) => console.log(`shem-golem update-agents: ${s}`), components })
process.exit(clean ? 0 : 1)
