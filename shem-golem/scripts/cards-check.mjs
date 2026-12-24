// The actors' permission cards grant no environment but the agent's id, its component's test flag and the
// application's own variables (test.sh's setup part, and
// with --mutants its mutant). Shem's provider reads Golem's REST API (`cleanup`, `SHEM_GOLEM_API_URL` and
// `SHEM_GOLEM_API_TOKEN`) only outside an actor's agent (`restApi`): an actor that could read it would take the paths
// with it, which its card does not allow (a move's REST reads), and a card that grants it hides the bug of 07771193,
// where an actor's read of `cleanup` threw and stopped its timers for good. So a card that grants an actor any other
// variable is refused here, whether golem.yaml was edited by hand or src/cards.ts made it (golem.yaml must match
// `npm run cards`: test.sh's cards check).
//   node scripts/cards-check.mjs [--mutants]
// Prints `ok - cards-env` or `not ok - cards-env: ...`; with --mutants, also runs the check on golem.yaml with an
// actor's card granted `SHEM_GOLEM_API_URL` (the `card-grants-api` mutant), and one granted `SHEM_GOLEM_TEST_TIMES`
// (`actor-reads-times`), which it must refuse.
import { readFileSync } from "node:fs"

// (the agent's id; a traced component's own test trace, `traceVariable(scope)`: SHEM_GOLEM_TRACE or
// SHEM_GOLEM_TRACE_<SCOPE>, and its creation times, `testTimesVariable(scope)`, a sender's only:
// SHEM_GOLEM_TEST_TIMES or SHEM_GOLEM_TEST_TIMES_<Scope>, decision 667; and the application's own variables that scripts/cards.ts lists in a component's `env`,
// decision 500: none of them Shem's or Golem's REST API's)
const appEnv = [...readFileSync(new URL("./cards.ts", import.meta.url), "utf8").matchAll(/\benv: \[([^\]]*)\]/g)]
  .flatMap((m) => [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]))
const ALLOWED = new Set(["GOLEM_AGENT_ID", ...appEnv.filter((v) => !/^(SHEM_|GOLEM_)/.test(v))])
const allowed = (v, type = "") => ALLOWED.has(v) || /^SHEM_GOLEM_TRACE(_[A-Za-z0-9]+)?$/.test(v) || (/Sender$/.test(type) && /^SHEM_GOLEM_TEST_TIMES(_[A-Za-z0-9]+)?$/.test(v))
/** The env grants of each agent type's card in a golem.yaml's `agents:` section that name a variable not allowed. */
const refusals = (yaml) => {
  const out = []
  let type
  for (const line of yaml.slice(yaml.search(/^agents:/m)).split("\n")) {
    const t = /^ {2}([A-Za-z0-9]+):\s*$/.exec(line)
    if (t) { type = t[1]; continue }
    const g = /"env\([^)]*\) @ [^:]+ : read : ([^"]+)"/.exec(line)
    if (g && !allowed(g[1].trim(), type)) out.push(`${type} reads ${g[1].trim()}`)
  }
  return out
}
const yaml = readFileSync(new URL("../golem.yaml", import.meta.url), "utf8")
let failed = false
const say = (name, bad) => { if (bad.length === 0) console.log(`ok - ${name}`); else { failed = true; console.log(`not ok - ${name}: ${bad.slice(0, 5).join("; ")}`) } }
say("cards-env", refusals(yaml))
if (process.argv.includes("--mutants")) {
  // (the first actor card's env grants, one more: Golem's REST API's URL)
  const at = yaml.indexOf('"env(?agent) @ ?agent : read : GOLEM_AGENT_ID"')
  const lineStart = yaml.lastIndexOf("\n", at) + 1
  const indent = yaml.slice(lineStart, at)
  const mutated = `${yaml.slice(0, lineStart)}${indent}"env(?agent) @ ?agent : read : SHEM_GOLEM_API_URL"\n${yaml.slice(lineStart)}`
  const caught = at >= 0 && refusals(mutated).some((r) => r.endsWith("SHEM_GOLEM_API_URL"))
  say("cards-env-mutant-card-grants-api", caught ? [] : ["the card-grants-api mutant was not refused"])
  // (the same actor card granted the creation times, a sender's alone: refused, decision 667)
  const times = `${yaml.slice(0, lineStart)}${indent}"env(?agent) @ ?agent : read : SHEM_GOLEM_TEST_TIMES"\n${yaml.slice(lineStart)}`
  const timesCaught = at >= 0 && refusals(times).some((r) => r.endsWith("SHEM_GOLEM_TEST_TIMES") && !/Sender reads/.test(r))
  say("cards-env-mutant-actor-reads-times", timesCaught ? [] : ["the actor-reads-times mutant was not refused"])
}
process.exit(failed ? 1 : 0)
