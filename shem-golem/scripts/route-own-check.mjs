// Checks scripts/route-own.mjs (ticket 494) with no server: the agents a router request names as its own, against
// creations shaped as scripts/creations.mjs reads them from Golem 1.6.5's log (the actor agent's name as `agentOf`
// gives it: ticket 495's kept log, `ShemTurnonce("arg:{\"run\":\"1798767615-cut\"}")`, 16 ms, and its router, 587 ms).
// - actor: `/shem/<actor>/<key>/<method>` names its router (path and query, as sent) and its actor's agent.
// - other-key: an actor agent of another key, or of another actor, is not its own.
// - other-mount: another component's mount (`/shem-other/<actor>/...`) names its actor's agent alike.
// - receipts: an actor's `/receipts/<handle>` route names its actor's agent too.
// - fn: `/shem/fn/<name>` (and `/shem/fn/<name>/...`) names its router only; so does a router path (`/shem/~log/...`).
// - others-router: another request's router is not its own.
// - agent: `agentOwn(name)` counts that agent's instance only: no router, no other agent.
// - worker: `workerOwn()` counts nothing until `learn(name)`; then that worker only, and a later `learn` of another
//   worker changes nothing (ticket 494 part c).
// Mutants (--mutants), each must fail a case: shem-only (another component's mount not read), key-encoded (the key left as the URL has it), fn-as-actor (a function's
// call taken for an actor's), escape-dropped (the agent's name not escaped in its RegExp), router-dropped (the
// request's router not named), agent-none (`agentOwn` naming no agent), worker-relearned (a later `learn` replaces the
// first), worker-known-early (every agent its own before any `learn`), worker-unlearned (`learn` names no agent).
//   node scripts/route-own-check.mjs [--mutants]
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { tmpdir } from "node:os"
import { isOwn } from "./creations.mjs"

const here = dirname(fileURLToPath(import.meta.url))
const SRC = readFileSync(join(here, "route-own.mjs"), "utf8")
const H = "http://127.0.0.1:9006/shem"
const key = (o) => encodeURIComponent(`arg:${JSON.stringify(o)}`)
const cut = `${H}/turnonce/${key({ run: "1798767615-cut" })}/bump`
const router = (url) => { const u = new URL(url); return { agent: "ShemHttp()", uri: `${u.pathname}${u.search}`, from: 0, to: 587 } }
const agent = (name) => ({ agent: name, uri: undefined, from: 600, to: 616 })
const AGENT = `ShemOtherInbox("h-1")`
const W = `ShemFunction("w-3-3-0")`
const CASES = [
  { name: "actor", url: `${cut}?t=1`, own: [router(`${cut}?t=1`), agent(`ShemTurnonce("arg:{\\"run\\":\\"1798767615-cut\\"}")`)], not: [] },
  { name: "other-key", url: cut, own: [], not: [agent(`ShemTurnonce("arg:{\\"run\\":\\"1798767615-cut2\\"}")`), agent(`ShemCounter("arg:{\\"run\\":\\"1798767615-cut\\"}")`)] },
  { name: "other-mount", url: `http://127.0.0.1:9006/shem-other/relay/${key({ run: 7 })}/ping`, own: [agent(`ShemRelay("arg:{\\"run\\":7}")`)], not: [] },
  { name: "receipts", url: `${H}/gate/${key({ name: "g1" })}/latched/receipts/h-1`, own: [agent(`ShemGate("arg:{\\"name\\":\\"g1\\"}")`)], not: [] },
  { name: "fn", url: `${H}/fn/slowreader`, own: [router(`${H}/fn/slowreader`)], not: [agent(`ShemFn("slowreader")`), agent(`ShemFunction("pool-1")`)] },
  { name: "fn-route", url: `${H}/fn/slowreader/receipts`, own: [], not: [agent(`ShemFn("slowreader")`)] },
  { name: "router-path", url: `${H}/~log/outside-key-unread`, own: [router(`${H}/~log/outside-key-unread`)], not: [agent(`Shem~log("outside-key-unread")`)] },
  { name: "others-router", url: cut, own: [], not: [router(`${H}/turnonce/${key({ run: "1798767615-control" })}/bump`)] },
  { name: "agent", agent: AGENT, own: [agent(AGENT)], not: [agent(`ShemOtherInbox("h-10")`), router(cut)] },
  { name: "worker", worker: W, later: `ShemFunction("w-3-4-0")`, own: [agent(W)], not: [agent(`ShemFunction("w-3-4-0")`), agent(`ShemFunction("w-3-3-01")`), router(cut)] },
]
const MUTANTS = {
  "worker-relearned": ["if (own.worker === undefined && typeof name", "if (typeof name"],
  "worker-known-early": ["const own = { uris: [], agents: undefined, worker: undefined,", "const own = { uris: [], agents: /./, worker: undefined,"],
  "worker-unlearned": ["own.worker = name; own.agents = new RegExp(`^${escape(name)}$`)", "own.worker = name"],
  "agent-none": ["export const agentOwn = (name) => ({ uris: [], agents: new RegExp(`^${escape(name)}$`) })", "export const agentOwn = (name) => ({ uris: [], agents: undefined })"],
  "shem-only": ["/^shem(-[a-z0-9]+)?$/.test(x)", "x === \"shem\""],
  "key-encoded": ["JSON.stringify(decodeURIComponent(key))", "JSON.stringify(key)"],
  "fn-as-actor": [`if (actor === "fn" || actor.startsWith("~")) return undefined`, `if (actor.startsWith("~")) return undefined`],
  "escape-dropped": ["new RegExp(`^${escape(agent)}$`)", "new RegExp(`^${agent}$`)"],
  "router-dropped": ["return ownOf(url, agent", "return ownOf(\"http://x/none\", agent"],
}
const dir = mkdtempSync(join(tmpdir(), "route-own-check-"))
let n = 0
const check = async (src) => {
  const file = join(dir, `route-own-${n++}.mjs`)
  writeFileSync(file, src.replace("./creations.mjs", pathToFileURL(join(here, "creations.mjs")).href))
  const { routeOwn, agentOwn, workerOwn } = await import(pathToFileURL(file).href)
  const out = []
  for (const c of CASES) {
    let own
    try { own = c.worker !== undefined ? workerOwn() : c.agent !== undefined ? agentOwn(c.agent) : routeOwn(c.url) } catch (e) { out.push(`${c.name}: threw ${e.message}`); continue }
    if (c.worker !== undefined) {
      // (before its worker is learned, no agent is its own; then the first learned, whatever is learned later)
      for (const x of [...c.own, ...c.not]) if (isOwn(x, own)) out.push(`${c.name}: ${x.agent} counted as its own before its worker was learned`)
      if (own.learn(c.worker) !== c.worker) out.push(`${c.name}: learn did not answer the name it was given`)
      own.learn(c.later)
    }
    for (const x of c.own) if (!isOwn(x, own)) out.push(`${c.name}: ${x.agent} (${x.uri ?? "its instance"}) not counted as its own`)
    for (const x of c.not) if (isOwn(x, own)) out.push(`${c.name}: ${x.agent} (${x.uri ?? "its instance"}) counted as its own`)
  }
  return out
}
let bad = 0
const failures = await check(SRC)
if (failures.length === 0) console.log(`ok - route-own-check: ${CASES.map((c) => c.name).join(", ")}`)
else { bad++; for (const f of failures) console.log(`not ok - route-own-check: ${f}`) }
if (process.argv.includes("--mutants")) {
  for (const [name, [from, to]] of Object.entries(MUTANTS)) {
    if (!SRC.includes(from)) { bad++; console.log(`not ok - route-own-check mutant ${name}: its text is not in scripts/route-own.mjs`); continue }
    const f = await check(SRC.replace(from, () => to))
    if (f.length === 0) { bad++; console.log(`not ok - route-own-check mutant ${name}: not caught`) }
    else console.log(`ok - route-own-check mutant ${name}: caught (${f.slice(0, 2).join(" | ")})`)
  }
}
rmSync(dir, { recursive: true, force: true })
process.exit(bad === 0 ? 0 : 1)
