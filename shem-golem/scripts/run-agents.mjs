// The agents a test run makes, deleted at its end, so runs do not pile agents up on the server (Golem keeps each
// agent, and an idle one in memory for 8 hours: thousands of them filled a server's memory).
//   node scripts/run-agents.mjs snapshot <file>   notes this app's agents before the run
//   node scripts/run-agents.mjs sweep <file>      deletes each of this app's agents not noted, by name, through Golem's
//                                                 REST API, until a look finds none left (at most five looks, 10 s apart:
//                                                 a scheduled invocation, a reap say, can still make one)
// The agents are found without listing them through Golem: the local server keeps one oplog database per agent in
// its data directory (kv-store/durable-oplog-<hash>.db), keyed by the agent's full id, `<component id>:<name>`. Only
// this app's components (shemgolem:effect-main and shemgolem:effect-other) are looked at.
// SHEM_GOLEM_DATA: the server's data directory (by default macOS's, ~/Library/Application Support/golem).
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const [mode, file] = process.argv.slice(2)
if (!["snapshot", "sweep"].includes(mode) || file === undefined) { console.error("usage: run-agents.mjs snapshot|sweep <file>"); process.exit(2) }
const data = process.env.SHEM_GOLEM_DATA ?? join(homedir(), "Library", "Application Support", "golem")
const api = (process.env.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const kv = join(data, "kv-store")

const componentId = (name) => {
  try {
    const out = execFileSync("golem", ["component", "get", "-L", name, "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
    return JSON.parse(out.slice(out.indexOf("{"))).componentId
  } catch { return undefined }
}
const components = new Set(["shemgolem:effect-main", "shemgolem:effect-other"].map(componentId).filter(Boolean))
const agents = () => {
  const ids = new Set()
  if (!existsSync(kv)) return ids
  for (const f of readdirSync(kv).filter((f) => /^durable-oplog-[0-9a-f]{64}\.db$/.test(f))) {
    let out = ""
    try {
      out = execFileSync("sqlite3", [`file:${join(kv, f)}?mode=ro`, "select distinct key from index_storage where namespace = 'durable-worker-oplog'"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
    } catch { continue }   // (deleted meanwhile)
    for (const id of out.split("\n").filter(Boolean)) if (components.has(id.slice(0, id.indexOf(":")))) ids.add(id)
  }
  return ids
}

if (mode === "snapshot") {
  const ids = agents()
  writeFileSync(file, JSON.stringify([...ids]))
  console.log(`# agents before the run: ${ids.size}`)
  process.exit(0)
}
const before = new Set(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [])
const del = async (id) => {
  const c = id.slice(0, id.indexOf(":")), name = id.slice(id.indexOf(":") + 1)
  const r = await fetch(`${api}/v1/components/${c}/workers/${encodeURIComponent(name)}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) })
    .catch(() => ({ status: 0 }))
  return r.status
}
let deleted = 0, failed = []
for (let look = 1; look <= 5; look++) {
  const left = [...agents()].filter((id) => !before.has(id))
  if (left.length === 0) break
  failed = []
  for (let i = 0; i < left.length; i += 16)
    await Promise.all(left.slice(i, i + 16).map(async (id) => {
      const s = await del(id)
      if (s === 200 || s === 204 || s === 404) deleted++
      else failed.push(`${id.slice(id.indexOf(":") + 1)} (${s})`)
    }))
  await new Promise((r) => setTimeout(r, 10_000))
}
const left = [...agents()].filter((id) => !before.has(id))
console.log(`# agents the run made, deleted: ${deleted}; left: ${left.length}${left.length ? ` (${left.slice(0, 5).map((id) => id.slice(id.indexOf(":") + 1)).join(", ")})` : ""}${failed.length ? `; not deleted: ${failed.slice(0, 5).join(", ")}` : ""}`)
process.exit(left.length === 0 ? 0 : 1)
