// Ticket 552's mutant, applied to a private copy of the built checks' helper (dist/test/held-again.js;
// ../../shem/test/mutant-run.mjs), judged by test/run-again-unheard.ts in its own words:
// - held-not-cut: a call whose only run is a run again the app holds is never cut, as before ticket 552, so its
//   caller hears that run's elements and then nothing (HA1: "was not answered").
// A control runs the check unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/held-again-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const NAME = "HA1 a call whose first run died with its runner before its caller heard it is answered by its run again, and a check judges it by that run"
const targets = { HA1: { test: "dist/test/run-again-unheard.js", check: `${NAME}: liveness`, style: "tap" } }
const mutants = [
  { name: "held-not-cut", target: "HA1", file: "dist/test/held-again.js", edits: [["if (run !== undefined)\n                return run;", "if (run !== undefined && false)\n                return run;"]], expect: "was not answered" }
]
const args = process.argv.slice(2)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-held-again-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "held-not-cut": [NAME]
}
process.exit(runBatch({ exact: EXACT, title: "cluster held-again", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 400_000 }))
