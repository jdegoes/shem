// The helper agent types decisions 509 and 591 removed (`Timer`: the router's `ShemTimer`, decision 504;
// `FunctionInput`: a function call's input agent, a slot of a pool inbox now, F2): a run that makes one of them has
// brought an emulation back, or a per-call agent. Each is
// named by its type, under any component's prefix (`Shem…Settler`). scripts/run-agents.mjs's `types` mode reads the
// run's agents (from the server's data directory, not Golem's listing, which costs about 12 ms an agent, G54) and
// refuses any of these types among them (`agent-types`); scripts/q-gate.mjs's rule 15 refuses their names in the
// provider's source.
//   node scripts/agent-types.mjs --mutants   the check's own mutants, offline: a run's agents with one of each removed
//                                            type must be refused, and a run's agents without them accepted
export const REMOVED_TYPES = ["Settler", "Mover", "MoveLease", "Deployed", "Timer", "FunctionInput"]
const typeOf = (id) => { const name = id.slice(id.indexOf(":") + 1); return name.slice(0, name.indexOf("(")) }
/** The agents (`<component id>:<agent id>`) of a removed type among `ids`, each with its type. */
export const removedAmong = (ids) => ids.flatMap((id) => {
  const t = typeOf(id)
  const hit = REMOVED_TYPES.find((r) => new RegExp(`^Shem[A-Za-z]*${r}$`).test(t))
  return hit === undefined ? [] : [{ id, type: hit }]
})
/** The types among `ids`, with how many of each, for the check's line. */
export const typeCounts = (ids) => {
  const m = new Map()
  for (const id of ids) { const t = typeOf(id); m.set(t, (m.get(t) ?? 0) + 1) }
  return [...m].sort((a, b) => b[1] - a[1])
}

if (process.argv[1] === new URL(import.meta.url).pathname && process.argv.includes("--mutants")) {
  let failed = false
  const clean = ["c1:ShemInbox(\"http-1\")", "c1:ShemCounter(\"arg:{}\")", "c2:ShemOtherSender(\"pool-2-0\")"]
  if (removedAmong(clean).length === 0) console.log("ok - agent-types: a run without a removed type is accepted")
  else { failed = true; console.log(`not ok - agent-types: a clean run refused: ${JSON.stringify(removedAmong(clean))}`) }
  for (const type of REMOVED_TYPES) for (const prefix of ["Shem", "ShemOther"]) {
    const id = `c1:${prefix}${type}("x")`
    if (removedAmong([...clean, id]).length === 1) console.log(`ok - agent-types mutant ${prefix}${type}-made caught`)
    else { failed = true; console.log(`not ok - agent-types mutant ${prefix}${type}-made: not caught`) }
  }
  process.exit(failed ? 1 : 0)
}
