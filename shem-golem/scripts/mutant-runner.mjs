// A static gate's mutant runner, shared by creator-gate.mjs and inspection-gate.mjs (ticket 114). A gate's
// `refusals(text)` gives `{ rule, text }` for each thing wrong with a source, by its rules; none, if it passes.
// - <gate>: the source as it is, every rule: each refusal is said, and fails the gate.
// - the control: the unmutated source must have no refusal of any rule a mutant (or the wrong-target self-test) is
//   judged against; else a mutant could be "caught" by the source's own fault, so no mutant is judged: the batch is a
//   harness error (`harness error - <gate>-control: ...`), and the process exits 2.
// - <gate>-mutant-<name>: the source changed so; caught only if the gate refuses it by the mutant's own rule, its
//   refusal said. Refusals by other rules are said too, and do not count.
// - <gate>-wrong-target: one mutant judged against another rule, which it does not break, must be "not caught": the
//   runner tells its rules apart. Judged only after the control passed.
// A mutant whose text to change is not in the source, or a gate that throws, is a harness error (exit 2), no verdict.
// Prints `ok - <name>: ...`, `not ok - <name>: ...` or `harness error - <name>: ...`; returns the exit code: 2 on a
// harness error, else 1 on a failure, else 0.

/** The gate's refusals of a text, or the harness error it threw. */
const judge = (refusals, text) => {
  try {
    const found = refusals(text)
    if (!Array.isArray(found) || !found.every((r) => typeof r?.rule === "string" && typeof r?.text === "string")) return { error: "the gate gave something other than a list of { rule, text }" }
    return { found }
  } catch (e) {
    return { error: `the gate threw: ${e instanceof Error ? e.stack ?? e.message : String(e)}` }
  }
}
const show = (rs) => rs.map((r) => `[${r.rule}] ${r.text}`).join("; ")

/**
 * Runs a gate on its source and its mutants.
 * @param {{ gate: string, source: string, refusals: (text: string) => Array<{ rule: string, text: string }>,
 *   mutants: Array<{ name: string, rule: string, from: string, to: string }>,
 *   wrongTarget: { mutant: string, rule: string } }} spec
 * @returns {number} the exit code
 */
export const runMutants = ({ gate, source, refusals, mutants, wrongTarget }) => {
  let failed = false, harness = false
  const ok = (name, why) => console.log(`ok - ${name}: ${why}`)
  const notOk = (name, why) => { failed = true; console.log(`not ok - ${name}: ${why}`) }
  const error = (name, why) => { harness = true; console.log(`harness error - ${name}: ${why}`) }
  const exit = () => harness ? 2 : failed ? 1 : 0

  // (the gate on the source as it is)
  const own = judge(refusals, source)
  if (own.error !== undefined) { error(gate, own.error); return exit() }
  if (own.found.length === 0) console.log(`ok - ${gate}`)
  else notOk(gate, show(own.found))

  // (the control: no refusal, in the source as it is, of a rule anything is judged against)
  const target = mutants.find((m) => m.name === wrongTarget.mutant)
  if (target === undefined) { error(`${gate}-wrong-target`, `no mutant named ${wrongTarget.mutant}`); return exit() }
  if (target.rule === wrongTarget.rule) { error(`${gate}-wrong-target`, `${wrongTarget.mutant}'s own rule, ${wrongTarget.rule}, is not another rule`); return exit() }
  const judged = new Set([...mutants.map((m) => m.rule), wrongTarget.rule])
  const already = own.found.filter((r) => judged.has(r.rule))
  if (already.length > 0) { error(`${gate}-control`, `the unmutated source is refused by a rule its mutants are judged against, so no mutant is judged: ${show(already)}`); return exit() }
  console.log(`ok - ${gate}-control: the unmutated source has no refusal of the ${judged.size} rules judged (${[...judged].join(", ")})`)

  // (each mutant, by its own rule)
  const outcomes = new Map()
  for (const m of mutants) {
    const name = `${gate}-mutant-${m.name}`
    if (!source.includes(m.from)) { error(name, `the source has no ${JSON.stringify(m.from)} to change`); continue }
    const r = judge(refusals, source.replace(m.from, m.to))
    if (r.error !== undefined) { error(name, r.error); continue }
    outcomes.set(m.name, r.found)
    const by = r.found.filter((x) => x.rule === m.rule), others = r.found.filter((x) => x.rule !== m.rule)
    const also = others.length > 0 ? `; also refused by other rules: ${show(others)}` : ""
    if (by.length > 0) ok(name, `caught by its rule ${m.rule}: ${by.map((x) => x.text).join("; ")}${also}`)
    else notOk(name, `not caught by its rule ${m.rule}: ${r.found.length === 0 ? "the gate passed the mutant" : `refused only by other rules: ${show(others)}`}`)
  }

  // (the self-test: a mutant judged against a rule it does not break is not caught)
  const found = outcomes.get(target.name)
  if (found !== undefined) {
    const name = `${gate}-wrong-target`
    const by = found.filter((x) => x.rule === wrongTarget.rule)
    const its = found.length > 0 ? `its refusals: ${show(found)}` : "the gate passed it"
    if (by.length === 0) ok(name, `${gate}-mutant-${target.name} (rule ${target.rule}) judged against rule ${wrongTarget.rule}: not caught (${its})`)
    else notOk(name, `${gate}-mutant-${target.name} (rule ${target.rule}) judged against rule ${wrongTarget.rule}: caught, so the runner does not tell rules apart (${its})`)
  }
  return exit()
}
