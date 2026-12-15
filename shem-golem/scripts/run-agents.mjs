// The agents a test run makes, deleted at its end, so runs do not pile agents up on the server (Golem keeps each
// agent, and an idle one in memory for 8 hours: thousands of them filled a server's memory).
//   node scripts/run-agents.mjs snapshot <file>   notes this app's agents before the run
//   node scripts/run-agents.mjs sweep <file> [<component>/<agent>...]
//                                                 deletes each of this app's agents not noted, by name, through Golem's
//                                                 REST API, until a look finds none left (at most five looks, 10 s apart:
//                                                 a scheduled invocation, a reap say, can still make one). It fails
//                                                 unless its first look finds agents the run made, each agent named
//                                                 (component name, then agent id: agents the run is known to have
//                                                 made and left) among them: a look that cannot see the agents (another
//                                                 data directory, no sqlite3, a changed layout) is a failure, not a
//                                                 clean sweep.
// Each look fails, rather than seeing nothing, if a component cannot be resolved, the data directory has no
// kv-store, sqlite3 cannot run, or a database that is still there cannot be read.
// The agents are found without listing them through Golem: the local server keeps one oplog database per agent in
// its data directory (kv-store/durable-oplog-<hash>.db), keyed by the agent's full id, `<component id>:<name>`. Only
// this app's components (shemgolem:effect-main and shemgolem:effect-other, or those SHEM_GOLEM_COMPONENTS names) are
// looked at.
// Every layer of an agent's oplog is read, as Golem's own scan of a component's agents reads them (golemcloud/golem
// v1.6.4, MultiLayerOplogService::scan_for_component: the primary, then each archive below it): the primary's entries
// (namespace `durable-worker-oplog`) and its presence marker (`durable-worker-oplog-present`), and each archive's
// (`durable-compressed-oplog-l<n>-<hash>.db`, `durable-worker-c<n>-oplog`; `durable-blob-oplog-l<n>-<hash>.db`,
// `durable-worker-b<n>-oplog`; each with its `-present`). Once an agent has 1,024 committed entries not yet archived
// (`entry_count_limit`), Golem copies them all to the compressed layer and deletes them from the primary in one
// transaction that writes the presence marker (sqlite.rs `drop_prefix`): until its next entry the primary holds the
// marker only. A look at the primary's entries alone missed such an agent: a pool inbox (every one of the 32 is moved
// so in a full run), `ShemInbox("pool-2-0")` in one run, which Golem said was Idle. Golem offers no supported way to
// find an agent but by its name or by listing agents, which these tests do not do.
// The router component's pool of inbox agents (`Shem…Inbox("pool-2-<n>")`, at most 16 of each inbox type: INBOX_POOL and POOL in
// src/shem-golem.ts) is kept: it is made once and reused by every call, so it is not swept, only counted, and a sweep
// that finds more of them than the pool holds fails. An earlier pool's inbox (`pool-1-<n>`, which the reaper's `pool`
// deletes once it holds no call) is not kept: one the run made is swept as any other agent.
// SHEM_GOLEM_DATA and SHEM_GOLEM_API_URL: the server's data directory and REST API (set by scripts/golem-server.mjs; it fails without them, never reading the main server's).
import { need } from "./env.mjs"
import { execFileSync } from "node:child_process"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"

const [mode, file, ...expected] = process.argv.slice(2)
if (!["snapshot", "sweep"].includes(mode) || file === undefined) { console.error("usage: run-agents.mjs snapshot|sweep <file>"); process.exit(2) }
const data = need("SHEM_GOLEM_DATA")
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"
const kv = join(data, "kv-store")

const fail = (why) => { console.log(`# ${why}`); process.exit(1) }
const componentId = (name) => {
  try {
    const out = execFileSync("golem", ["component", "get", "-L", name, "--format", "json"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 60_000 })
    return JSON.parse(out.slice(out.indexOf("{"))).componentId
  } catch { return undefined }
}
// (SHEM_GOLEM_COMPONENTS: another app's components, the router's first, as the ordering copy's for a property suite's
// server in npm run test:parallel)
const names = (process.env.SHEM_GOLEM_COMPONENTS ?? "shemgolem:effect-main,shemgolem:effect-other").split(",")
const ids = new Map(names.map((n) => [n, componentId(n)]))
try { execFileSync("sqlite3", ["-version"], { stdio: "ignore", timeout: 10_000 }) } catch (e) { fail(`sqlite3 cannot run (${e.message.split("\n")[0]}): the agents cannot be found`) }
// (a snapshot on a server where this app is not deployed yet, as npm test's fresh one: it has none of this app's
// agents, which is shown, not assumed: the server has no agent at all)
if (mode === "snapshot" && [...ids.values()].some((id) => typeof id !== "string")) {
  const all = agents(() => true)
  if (all.size > 0) fail(`a component of this app could not be resolved, and the server has ${all.size} agents: its agents cannot be told`)
  writeFileSync(file, "[]")
  console.log("# agents before the run: 0 (this app not deployed, the server without agents)")
  process.exit(0)
}
for (const [n, id] of ids) if (typeof id !== "string") fail(`the component ${n} could not be resolved: its agents cannot be found`)
const components = new Set(ids.values())
function agents(ours = (id) => components.has(id.slice(0, id.indexOf(":")))) {
  const ids = new Set()
  if (!existsSync(kv)) fail(`${kv} does not exist: the agents cannot be found (SHEM_GOLEM_DATA: the server's data directory)`)
  // (each layer's databases, in the order Golem's own scan reads them: the primary, then the archives; see the top)
  const layer = (f) => f.startsWith("durable-oplog-") ? 0 : Number(/-l(\d+)-/.exec(f)[1]) + (f.startsWith("durable-blob-") ? 1000 : 0)
  const files = readdirSync(kv).filter((f) => /^durable-(oplog|compressed-oplog-l\d+|blob-oplog-l\d+)-[0-9a-f]{64}\.db$/.test(f)).sort((a, b) => layer(a) - layer(b) || (a < b ? -1 : 1))
  for (const f of files) {
    // (read-only; a database in WAL mode that the server has closed has no -wal or -shm file, which a read-only
    // connection cannot make (SQLITE_CANTOPEN): with no -wal file, everything is in the database itself, so it is read
    // as immutable)
    // (an agent's entries, or its presence marker: `durable-worker-oplog` in the primary, `durable-worker-c<n>-oplog`
    // and `durable-worker-b<n>-oplog` in the archives, each with its `-present` twin)
    // (`.timeout`: a database Golem is writing that moment is waited for, SQLite's busy timeout, up to 10 s; without it
    // a read-only look failed at once with "database is locked", seen once in a parallel run's sweep, 2026-12-14, on a
    // database whose table was not yet committed)
    const read = (how) => execFileSync("sqlite3", ["-cmd", ".timeout 10000", `file:${join(kv, f)}?${how}`, "select distinct key from index_storage where namespace glob 'durable-worker-oplog' or namespace glob 'durable-worker-oplog-present' or namespace glob 'durable-worker-[cb][0-9]*-oplog' or namespace glob 'durable-worker-[cb][0-9]*-oplog-present'"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], timeout: 30_000 })
    let out = ""
    try { out = read("mode=ro") } catch (e) {
      if (!existsSync(join(kv, f))) continue   // (deleted meanwhile)
      let why = String(e.stderr ?? e.message).split("\n")[0]
      if (!existsSync(join(kv, `${f}-wal`))) {
        try { out = read("immutable=1"); why = undefined } catch (e2) { why = `${why}; as immutable: ${String(e2.stderr ?? e2.message).split("\n")[0]}` }
      }
      if (why !== undefined) {
        if (!existsSync(join(kv, f))) continue
        // (a database Golem has just made, its table not yet committed, holds no agent yet: seen once, beside a
        // running test, a primary database with no `index_storage`, as read-only and as immutable)
        if (why.split("; as immutable: ").every((w) => /no such table: index_storage/.test(w))) continue
        fail(`${f} could not be read: ${why}`)
      }
    }
    for (const id of out.split("\n").filter(Boolean)) if (ours(id)) ids.add(id)
  }
  return ids
}

if (mode === "snapshot") {
  const ids = agents()
  writeFileSync(file, JSON.stringify([...ids]))
  console.log(`# agents before the run: ${ids.size}`)
  process.exit(0)
}
if (!existsSync(file)) fail(`${file} does not exist: no snapshot of the agents before the run`)
// (a slot's second watcher's slot ends in "+": src/shem-golem.ts's TAKEOVER)
const pooled = (id) => /:Shem[A-Za-z]*Inbox\("pool-2-\d+"\)$/.test(id) || /:Shem[A-Za-z]*Watcher\("pool-2-\d+\+?"\)$/.test(id)
const before = new Set([...JSON.parse(readFileSync(file, "utf8")), ...[...agents()].filter(pooled)])
const del = async (id) => {
  const c = id.slice(0, id.indexOf(":")), name = id.slice(id.indexOf(":") + 1)
  const r = await fetch(`${api}/v1/components/${c}/workers/${encodeURIComponent(name)}`, { method: "DELETE", headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) })
    .catch((e) => ({ status: 0, why: `${e?.name}: ${e?.message}${e?.cause ? ` (${e.cause.code ?? ""} ${e.cause.message ?? e.cause})` : ""}` }))
  return r.status === 0 ? `0 ${r.why}` : r.status
}
// (the run's own agents, as the first look finds them: some, and each one named)
const made = [...agents()].filter((id) => !before.has(id))
const missing = expected.map((e) => `${ids.get(e.slice(0, e.indexOf("/")))}:${e.slice(e.indexOf("/") + 1)}`).filter((id) => !made.includes(id))
if (made.length === 0) fail("the first look found no agent the run made: the look cannot see them, or the run made none")
if (missing.length > 0) fail(`the first look did not find agents the run made: ${missing.join(", ")} (found ${made.length})`)
let deleted = 0, failed = []
for (let look = 1; look <= 5; look++) {
  const left = look === 1 ? made : [...agents()].filter((id) => !before.has(id))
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
const pool = [...agents()].filter(pooled)
const byType = new Map()
for (const id of pool) { const t = id.replace(/\("pool.*$/, ""); byType.set(t, (byType.get(t) ?? 0) + 1) }
// (16 of each inbox type, and two watchers a slot)
const over = [...byType].filter(([t, n]) => n > (t.endsWith("Watcher") ? 32 : 16))
if (over.length > 0) { console.log(`# more pool inboxes than the pool holds: ${over.map(([t, n]) => `${t.slice(t.indexOf(":") + 1)} ${n}`).join(", ")}`); process.exit(1) }
// (the pool is made whole at each deploy, `pool` in src/shem-golem.ts: 16 inboxes and 32 watchers of the router's
// component. One this look does not find is either not there, or there and not seen, which would make every look of
// this script doubtful: Golem is asked which, and either fails the sweep)
const router = ids.get(names[0])
const absent = [["ShemInbox", ""], ["ShemWatcher", ""], ["ShemWatcher", "+"]].flatMap(([t, mark]) => Array.from({ length: 16 }, (_, i) => `${router}:${t}("pool-2-${i}${mark}")`)).filter((id) => !pool.includes(id))
if (absent.length > 0) {
  const said = await Promise.all(absent.map(async (id) => {
    const name = id.slice(id.indexOf(":") + 1)
    const r = await fetch(`${api}/v1/components/${router}/workers/${encodeURIComponent(name)}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) })
      .then(async (x) => `${x.status}${x.status === 200 ? ` (${(await x.json()).status ?? "?"})` : ""}`, (e) => `no answer (${e?.cause?.code ?? e?.message})`)
    return `${name}: Golem says ${r}`
  }))
  console.log(`# pool agents this look did not find: ${said.join("; ")}`)
  process.exit(1)
}
console.log(`# agents the run made: ${made.length} found${expected.length > 0 ? ` (${expected.length} named among them)` : ""}, deleted: ${deleted}; left: ${left.length}${left.length ? ` (${left.slice(0, 5).map((id) => id.slice(id.indexOf(":") + 1)).join(", ")})` : ""}${failed.length ? `; not deleted: ${failed.slice(0, 5).join(", ")}` : ""}; kept: ${pool.length} pool agents (${[...byType].sort().map(([t, n]) => `${t.slice(t.indexOf(":") + 1)} ${n}`).join(", ")})`)
process.exit(left.length === 0 ? 0 : 1)
