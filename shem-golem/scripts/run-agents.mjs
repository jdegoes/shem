// The agents a test run makes, listed through Golem (never deleted: every server a test runs on is its own,
// thrown away with its data at the end, scripts/golem-server.mjs, so deleting them one by one bought nothing, and a
// sweep of 632 deletes ran silent past the hang guard, ticket 322).
//   node scripts/run-agents.mjs snapshot <file>   notes this app's agents before the run
//   node scripts/run-agents.mjs types <file>      the run's agents (those not noted) by type: `ok - agent-types` unless
//                                                 one is of a type decision 509 removed (scripts/agent-types.mjs);
//                                                 says how long the look took
//   node scripts/run-agents.mjs seen <file> [<component>/<agent>...]
//                                                 one look at this app's agents not noted: it fails unless it finds
//                                                 agents the run made, each agent named (component name, then agent
//                                                 id: agents the run is known to have made) among them, so a look that
//                                                 cannot see the agents (another server, a listing refused) is a
//                                                 failure, never taken for a clean run; and unless each
//                                                 component's senders are 16 of a type, none missing and none more (no
//                                                 sender leaks). A listing, admin use, which tests may make.
// Each look lists the agents through Golem's own interface, its REST API's paged listing of a component's agents
// (`POST /v1/components/{id}/workers/find`, `precise`): listing is admin use, fit for tests (decision 502), and
// Golem's on-disk layout is its own, which can change under us without a word (the coordinator, 2026-12-29; before,
// the look read each agent's oplog databases in the data directory). Only this app's components
// (shemgolem:effect-main and shemgolem:effect-other, or those SHEM_GOLEM_COMPONENTS names) are listed. A look fails,
// rather than seeing nothing, if a component cannot be resolved or a page is refused; an agent a page boundary
// repeats is counted once.
// The listing is judged by its progress: pages answered and the cursor advancing (ticket 490), not a wall bound on a
// page. Golem's time for a page is its own and unexplained at the sizes a run reaches: about 10 s for a page of 500 at
// Golem's memory limit, and 24 to 89 s for the last one (G60's 2027-01-01 observation). 30 s, the page's bound
// before, failed the pool part's look on main. Each page answered says so on stderr, as a progress line
// (`# run-agents: <component>: page <n> answered, <k> agents so far, in <s> s`), and nothing else speaks while a page
// is awaited. A page with no answer stays silent, and the caller's deadline for silence (scripts/progress.mjs, at
// test.sh's HANG_GUARD) stops the look and fails it as hung. So a server that answers nothing fails, and a slow page
// that is answered passes. A page that answers its own cursor as the next fails at once: the listing cannot end.
// Each component's senders (`Shem…Sender("pool-2-<n>")`, 16 of each sender type: every wire to an actor goes through
// one) are made once and reused: a look that finds more than 16 of a type fails.
// SHEM_GOLEM_API_URL: the server's REST API (set by scripts/golem-server.mjs; it fails without it, never listing the main server's).
import { need } from "./env.mjs"
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import { removedAmong, typeCounts } from "./agent-types.mjs"
import { longFetch } from "shem/node"

const [mode, file, ...expected] = process.argv.slice(2)
if (!["snapshot", "seen", "types"].includes(mode) || file === undefined) { console.error("usage: run-agents.mjs snapshot|seen|types <file>"); process.exit(2) }
const api = need("SHEM_GOLEM_API_URL").replace(/\/+$/, "")
const token = process.env.SHEM_GOLEM_API_TOKEN ?? "5c832d93-ff85-4a8f-9803-513950fdfdb1"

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
// (a snapshot on a server where this app is not deployed yet, as npm test's fresh one: a component not deployed has no
// agent, so there are none of this app's)
if (mode === "snapshot" && [...ids.values()].some((id) => typeof id !== "string")) {
  if ([...ids.values()].some((id) => typeof id === "string")) fail("one component of this app resolves and another does not: its agents cannot be told")
  writeFileSync(file, "[]")
  console.log("# agents before the run: 0 (this app not deployed)")
  process.exit(0)
}
for (const [n, id] of ids) if (typeof id !== "string") fail(`the component ${n} could not be resolved: its agents cannot be found`)
const components = new Set(ids.values())
/** This app's agents, `<component id>:<agent id>`, from Golem's paged listing of each component (each once). */
async function agents() {
  const found = new Set()
  for (const c of components) {
    let cursor, listed = 0
    for (let n = 1; ; n++) {
      if (n > 1000) fail(`the listing of ${c} did not end within 1000 pages`)
      const t = Date.now()
      // (no wall bound: the page is judged by the caller's deadline for silence, above; sent through longFetch, as
      // Node's fetch would cut a page unanswered for 300 s, a bound of its own, ticket 637)
      const r = await longFetch(`${api}/v1/components/${c}/workers/find`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ count: 500, precise: true, ...(cursor ? { cursor } : {}) }) })
        .catch((e) => fail(`the listing of ${c} got no answer at page ${n}: ${e?.name}: ${e?.message}${e?.cause ? ` (${e.cause.code ?? ""} ${e.cause.message ?? e.cause})` : ""}`))
      if (!r.ok) fail(`the listing of ${c} was refused at page ${n}: ${r.status} ${(await r.text()).slice(0, 200)}`)
      const page = await r.json()
      for (const w of page.workers ?? []) {
        const name = w.agentId?.agentId
        if (typeof name !== "string") fail(`the listing of ${c} gave an agent without its id: ${JSON.stringify(w).slice(0, 200)}`)
        found.add(`${c}:${name}`)
      }
      listed += (page.workers ?? []).length
      console.error(`# run-agents: ${c}: page ${n} answered, ${listed} agents so far, in ${((Date.now() - t) / 1000).toFixed(1)} s`)
      if (!page.cursor) break
      // (a cursor that does not advance would list the same page for good)
      if (JSON.stringify(page.cursor) === JSON.stringify(cursor)) fail(`the listing of ${c} answered page ${n}'s own cursor (${JSON.stringify(cursor)}) as the next: it cannot end`)
      cursor = page.cursor
    }
  }
  return found
}
if (mode === "snapshot") {
  const ids = await agents()
  writeFileSync(file, JSON.stringify([...ids]))
  console.log(`# agents before the run: ${ids.size}`)
  process.exit(0)
}
if (!existsSync(file)) fail(`${file} does not exist: no snapshot of the agents before the run`)
if (mode === "types") {
  const t0 = Date.now()
  const noted = new Set(JSON.parse(readFileSync(file, "utf8")))
  const run = [...(await agents())].filter((id) => !noted.has(id))
  const ms = Date.now() - t0
  const bad = removedAmong(run)
  const counts = typeCounts(run).slice(0, 12).map(([t, n]) => `${t} ${n}`).join(", ")
  if (bad.length === 0) console.log(`ok - agent-types: none of a removed type among the run's ${run.length} agents (listed in ${ms} ms through Golem's REST API; ${counts})`)
  else console.log(`not ok - agent-types: ${bad.length} of a type decision 509 removed: ${bad.slice(0, 5).map((b) => b.id.slice(b.id.indexOf(":") + 1)).join(", ")} (of ${run.length}; ${counts})`)
  process.exit(bad.length === 0 ? 0 : 1)
}
const pooled = (id) => /:Shem[A-Za-z]*Sender\("pool-2-\d+"\)$/.test(id)
const before = new Set(JSON.parse(readFileSync(file, "utf8")))
// (the run's own agents, as one look finds them: some, and each one named)
const all = [...(await agents())]
const made = all.filter((id) => !before.has(id) && !pooled(id))
const missing = expected.map((e) => `${ids.get(e.slice(0, e.indexOf("/")))}:${e.slice(e.indexOf("/") + 1)}`).filter((id) => !made.includes(id))
if (made.length === 0) fail("the look found no agent the run made: the look cannot see them, or the run made none")
if (missing.length > 0) fail(`the look did not find agents the run made: ${missing.join(", ")} (found ${made.length})`)
const pool = all.filter(pooled)
const byType = new Map()
for (const id of pool) { const t = id.replace(/\("pool.*$/, ""); byType.set(t, (byType.get(t) ?? 0) + 1) }
// (16 of each sender type)
const over = [...byType].filter(([, n]) => n > 16)
if (over.length > 0) { console.log(`# more senders than the pool holds: ${over.map(([t, n]) => `${t.slice(t.indexOf(":") + 1)} ${n}`).join(", ")}`); process.exit(1) }
// (the senders are made whole at each deploy, `pool` in src/shem-golem.ts: 16 of each component. One this look does
// not find is either not there, or there and not seen, which would make every look of this script doubtful: Golem is
// asked which, by name, and either fails the look)
// (and each component's senders, whatever its type's prefix, its scope's: one of each slot)
const absent = []
for (const id of components) for (let i = 0; i < 16; i++)
  if (!pool.some((x) => x.startsWith(`${id}:Shem`) && x.endsWith(`Sender("pool-2-${i}")`))) absent.push(`${id}:${id === ids.get(names[0]) ? "ShemSender" : "Shem…Sender"}("pool-2-${i}")`)
if (absent.length > 0) {
  const said = await Promise.all(absent.map(async (id) => {
    const name = id.slice(id.indexOf(":") + 1)
    const r = await fetch(`${api}/v1/components/${id.slice(0, id.indexOf(":"))}/workers/${encodeURIComponent(name)}`, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000) })
      .then(async (x) => `${x.status}${x.status === 200 ? ` (${(await x.json()).status ?? "?"})` : ""}`, (e) => `no answer (${e?.cause?.code ?? e?.message})`)
    return `${name}: Golem says ${r}`
  }))
  console.log(`# pool agents this look did not find: ${said.join("; ")}`)
  process.exit(1)
}
console.log(`# agents the run made: ${made.length} found${expected.length > 0 ? ` (${expected.length} named among them)` : ""}, none deleted (the server goes with its data); senders: ${pool.length} (${[...byType].map(([t, n]) => `${t.slice(t.indexOf(":") + 1)} ${n}`).join(", ")})`)
process.exit(0)
