// Ticket 455: the files of the test suite that the runner holds for its liveness phase (test/manifest.json's
// `"phase": "liveness"`, core's test/run-file.mjs) are exactly the files a storage probe judges: those that import
// `probe` from ./gates.js. Beside the rest of the suite those files found their storage saturated (decision 1072), so
// a probed file left out of the phase runs into it again, and a file the phase holds for nothing narrows the run.
// - LP1 the manifest marks exactly the probed files;
// - `--mutants`: the check run on a manifest with one probed file unmarked, and on one with an unprobed file marked,
//   must fail each, naming the file.
//   node test/liveness-phase-check.mjs [--mutants]
import { readFileSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const test = dirname(fileURLToPath(import.meta.url))
const suite = JSON.parse(readFileSync(join(test, "manifest.json"), "utf8")).test
/** Whether test file `name`'s source imports `probe` from ./gates.js. */
const probed = (name) => {
  let src
  try { src = readFileSync(join(test, `${name.split(":")[0]}.ts`), "utf8") } catch { return false }
  return [...src.matchAll(/import\s*\{([^}]*)\}\s*from\s*"\.\/gates\.js"/g)].some((m) => m[1].split(",").map((s) => s.trim()).includes("probe"))
}
/** What is wrong with `entries` (the test suite's manifest). */
const wrong = (entries) => {
  const out = []
  for (const [name, m] of Object.entries(entries)) {
    const marked = m.phase === "liveness", p = probed(name)
    if (p && !marked) out.push(`${name} imports the storage probe but is not in the liveness phase`)
    if (!p && marked) out.push(`${name} is in the liveness phase but imports no storage probe`)
  }
  return out
}
let failed = false
const say = (name, w) => { if (w.length === 0) console.log(`ok - ${name}`); else { failed = true; console.log(`not ok - ${name}: ${w.join("; ")}`) } }

const real = wrong(suite)
const count = Object.values(suite).filter((m) => m.phase === "liveness").length
say(`LP1 the liveness phase is exactly the ${count} files a storage probe judges`, count === 0 ? ["HARNESS: no file is in the liveness phase"] : real)
if (process.argv[2] === "--mutants") {
  const some = Object.keys(suite).find((n) => suite[n].phase === "liveness")
  const other = Object.keys(suite).find((n) => suite[n].phase === undefined && !probed(n))
  const unmarked = { ...suite, [some]: { ...suite[some], phase: undefined } }
  const marked = { ...suite, [other]: { ...suite[other], phase: "liveness" } }
  say(`mutant probed-unmarked (${some}) fails LP1, naming it`, wrong(unmarked).some((w) => w.startsWith(`${some} imports`)) ? [] : ["LP1 passed it"])
  say(`mutant unprobed-marked (${other}) fails LP1, naming it`, wrong(marked).some((w) => w.startsWith(`${other} is in`)) ? [] : ["LP1 passed it"])
}
process.exit(failed ? 1 : 0)
