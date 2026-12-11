// The local Golem server's footprint, without listing agents through Golem: its process's resident memory, the agents
// its executor holds in memory (from /metrics), and the agents that exist, counted from its data directory (one
// directory per agent, under agents/<environment>/<component>/, named by its type and key), by agent type.
//   node scripts/server-stats.mjs [--json]
// SHEM_GOLEM_DATA: the server's data directory (by default macOS's, ~/Library/Application Support/golem).
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync } from "node:fs"
import { homedir } from "node:os"
import { join } from "node:path"

const data = process.env.SHEM_GOLEM_DATA ?? join(homedir(), "Library", "Application Support", "golem")
const api = (process.env.SHEM_GOLEM_API_URL ?? "http://localhost:9881").replace(/\/+$/, "")
let rssMiB
try {
  const pid = execFileSync("pgrep", ["-f", "golem server run"], { encoding: "utf8" }).trim().split("\n")[0]
  rssMiB = Math.round(Number(execFileSync("ps", ["-o", "rss=", "-p", pid], { encoding: "utf8" }).trim()) / 1024)
} catch { rssMiB = undefined }
const metrics = await fetch(`${api}/metrics`).then((r) => r.text(), () => "")
const metric = (re) => Number(re.exec(metrics)?.[1] ?? NaN)
const inMemory = metric(/^cache_size\{cache="active_agents"\} (\d+)/m)
const alive = metric(/^golem_worker_store_alive_count\{[^}]*\} (\d+)/m)
const byType = {}
let agents = 0
const root = join(data, "agents")
if (existsSync(root))
  for (const env of readdirSync(root).filter((d) => !d.startsWith(".")))
    for (const component of readdirSync(join(root, env)))
      for (const agent of readdirSync(join(root, env, component))) {
        agents++
        const type = agent.split("__")[0]
        byType[type] = (byType[type] ?? 0) + 1
      }
const stats = { rssMiB, inMemory, alive, agents, byType }
if (process.argv.includes("--json")) console.log(JSON.stringify(stats))
else console.log(`rss ${rssMiB} MiB, ${inMemory} agents in memory (${alive} instances), ${agents} agents: ${Object.entries(byType).sort((a, b) => b[1] - a[1]).map(([t, n]) => `${t} ${n}`).join(", ")}`)
