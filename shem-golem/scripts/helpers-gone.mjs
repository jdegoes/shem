// Whether Golem agents exist, through Golem's REST API (test.sh: each call's helper agents are deleted once it
// ends). Usage: node scripts/helpers-gone.mjs <component id> <seconds to wait> <agent id>...
// Prints `gone <id>` for each agent that is (or becomes, within the wait) unknown to Golem, `left <id> <status>` for
// each still there (at once for one Golem has Failed, which is never deleted: scripts/agent-state.mjs); exits non-zero
// if any is left. Reads SHEM_GOLEM_API_URL and SHEM_GOLEM_API_TOKEN (test.sh sets them as golem.yaml does: the local
// server and its well-known local admin token).
import { need } from "./env.mjs"
import { notFailed } from "./agent-state.mjs"
const [component, seconds, ...names] = process.argv.slice(2)
const url = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const status = async (name) => {
  const r = await fetch(`${url}/v1/components/${component}/workers/${encodeURIComponent(name)}`, { headers: { authorization: `Bearer ${token}` } })
  const body = await r.text()
  if (r.status === 404) return "gone"
  if (r.status !== 200) return `answered ${r.status}: ${body.slice(0, 200)}`
  // (one Golem has Failed is never deleted: said at once, `notFailed`)
  try { notFailed(name, body) } catch (e) { failed.add(name); return `failed: ${e.message}` }
  return `left (${JSON.parse(body).status})`
}
const deadline = Date.now() + Number(seconds) * 1000
let left = names
const seen = new Map(), failed = new Set()
while (true) {
  const next = []
  for (const n of left) { const s = await status(n); seen.set(n, s); if (s !== "gone") next.push(n) }
  left = next
  if (left.length === 0 || failed.size > 0 || Date.now() > deadline) break
  await new Promise((r) => setTimeout(r, 1000))
}
for (const n of names) console.log(seen.get(n) === "gone" ? `gone ${n}` : `left ${n} ${seen.get(n)}`)
process.exit(left.length === 0 ? 0 : 1)
