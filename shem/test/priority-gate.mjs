// The priority gate: code/test-all.mjs lowers its priority to 19 first (test/priority.mjs); started at 19 or lower
// already it must go on, not fail. Two runs, each under `nice -n 19` from a shell itself at nice 5 (so at 20), ended at
// once on the call's EACCES, 2026-12-19. This checks the step on its own, in `npm test`, each case a node started
// under `nice` that calls it and says its priority before and after:
// - under `nice -n 19` (19 from a shell at 0, 20 from one niced already) and under `nice -n 20` (20, where the two
//   runs were): no failure, the priority left as it was;
// - at this process's own priority, when it is below 19: lowered to 19. Under test-all (which lowers its own priority
//   first and says so in SHEM_TEST_ALL_PRIORITY, inherited) there is nothing to lower, and the case says it was not
//   checked; anywhere else, a --mutants run at 19 or lower is a harness error, so never-lowers is always judged there.
//
//   node test/priority-gate.mjs             the cases
//   node test/priority-gate.mjs --mutants   also: a control (the module as it is), then each mutant, a copy of the
//                                           module with one edit, judged by its own case's words
import { spawnSync } from "node:child_process"
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { getPriority, tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const HERE = dirname(fileURLToPath(import.meta.url))
const MODULE = join(HERE, "priority.mjs")
const OWN = getPriority()
const UNDER_TEST_ALL = process.env.SHEM_TEST_ALL_PRIORITY !== undefined

/** A node under `nice` (its arguments, or none) that calls the module's step: its priority before and after, or how it failed. */
const call = (module, nice) => {
  const src = `import { getPriority } from "node:os"; import { lowestPriority } from ${JSON.stringify(pathToFileURL(module).href)}
const before = getPriority()
try { lowestPriority(); console.log(JSON.stringify({ before, after: getPriority() })) } catch (e) { console.log(JSON.stringify({ before, failed: String(e.info?.code ?? e.code ?? e) })) }`
  const argv = [process.execPath, "--input-type=module", "-e", src]
  const r = nice === undefined ? spawnSync(argv[0], argv.slice(1), { encoding: "utf8" }) : spawnSync("nice", [...nice, ...argv], { encoding: "utf8" })
  try { return JSON.parse(r.stdout.trim().split("\n").at(-1)) } catch { return { failed: `HARNESS ERROR, no answer (exit ${r.status}): ${(r.stderr || r.stdout).slice(0, 200)}` } }
}

/** Each case's failure, in its own words, or undefined (`lowers` is "not checked" at 19 or lower). */
const cases = (module) => {
  const left = (nice) => {
    const r = call(module, nice)
    if (r.failed !== undefined) return `under nice ${nice.join(" ")} (at ${r.before ?? "?"}) the step failed: ${r.failed}`
    if (r.before < 19) return `under nice ${nice.join(" ")} the node was at ${r.before}, not 19 or lower: the case checks nothing`
    return r.after === r.before ? undefined : `under nice ${nice.join(" ")} the step moved the priority from ${r.before} to ${r.after}`
  }
  const lowers = () => {
    if (OWN >= 19) return UNDER_TEST_ALL ? "not checked" : `HARNESS ERROR, this process started at ${OWN}, not below 19, and not under test-all: nothing to lower`
    const r = call(module, undefined)
    if (r.failed !== undefined) return `at ${r.before} the step failed: ${r.failed}`
    return r.after === 19 ? undefined : `at ${r.before} the step left the priority at ${r.after}, not 19`
  }
  return { "nice-19": left(["-n", "19"]), "nice-20": left(["-n", "20"]), lowers: lowers() }
}

const words = {
  "nice-19": "started under nice -n 19, the step goes on and leaves the priority as it was",
  "nice-20": "started under nice -n 20, the step goes on and leaves the priority as it was",
  lowers: "started below 19, the step lowers the priority to 19"
}
const own = cases(MODULE)
let failed = false
for (const [k, why] of Object.entries(own)) {
  if (why === undefined) console.log(`ok - priority gate ${k}: ${words[k]}`)
  else if (why === "not checked") console.log(`ok - priority gate ${k}: not checked, this process is at ${OWN} already (under test-all; its --mutants run elsewhere checks it)`)
  else { failed = true; console.log(`not ok - priority gate ${k}: ${why}`) }
}

if (process.argv.includes("--mutants")) {
  const text = readFileSync(MODULE, "utf8")
  // (each mutant: the edit, the case that must fail and its words; a "lowers" mutant is judged only below 19)
  const mutants = [
    { name: "unconditional", from: "  if (getPriority() < 19) setPriority(19)\n", to: "  setPriority(19)\n", target: "nice-20", expect: "the step failed: EACCES" },
    { name: "never-lowers", from: "  if (getPriority() < 19) setPriority(19)\n", to: "", target: "lowers", expect: "not 19" }
  ]
  const dir = mkdtempSync(join(tmpdir(), "shem-priority-gate-"))
  try {
    if (OWN >= 19 && !UNDER_TEST_ALL) { failed = true; console.log(`not ok - priority gate mutants: HARNESS ERROR, started at ${OWN}, not below 19 (and not under test-all), so never-lowers cannot be judged; no verdict counts`) }
    else if (Object.values(own).some((w) => w !== undefined && w !== "not checked")) { failed = true; console.log("not ok - priority gate mutants: HARNESS ERROR, the control (the module as it is) fails a case; no verdict counts") }
    else for (const mu of mutants) {
      if (text.split(mu.from).length !== 2) { failed = true; console.log(`not ok - priority gate mutant ${mu.name}: does not apply (its text is not in priority.mjs exactly once)`); continue }
      const copy = join(dir, `${mu.name}.mjs`)
      writeFileSync(copy, text.replace(mu.from, mu.to))
      const why = cases(copy)[mu.target]
      if (why === "not checked") console.log(`ok - priority gate mutant ${mu.name}: not judged, this process is at ${OWN} already, so case ${mu.target} is not checked`)
      else if (why !== undefined && why.includes(mu.expect)) console.log(`ok - priority gate mutant ${mu.name} caught by case ${mu.target}: "${mu.expect}"`)
      else { failed = true; console.log(`not ok - priority gate mutant ${mu.name}: not caught by case ${mu.target}${why !== undefined ? ` (it failed otherwise: ${why})` : ""}`) }
    }
  } finally { rmSync(dir, { recursive: true, force: true }) }
}
process.exit(failed ? 1 : 0)
