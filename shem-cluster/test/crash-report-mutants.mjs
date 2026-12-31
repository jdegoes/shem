// The mutant of ticket 173's one crash report over the wire, on Effect Cluster, applied to a private copy of the
// provider with its copy of core (node_modules/shem; ../../shem/test/mutant-run.mjs), caught only when its check fails
// in its own words:
// - `bare-crash-report`: core's `executeCall` reports a crash of its function's implementation as the Cause's bare
//   text, the function unnamed, as before ticket 173 (CR-CL1: "in other words than defectReport's (bare)"). Core's
//   test/crash-report-mutants.mjs judges it on memory.
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/crash-report-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkEdits, runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const CORE = "node_modules/shem/dist/src/shem/internal/execute.js"
const targets = { CL1: { test: "dist/test/crash-report.js", check: "CR-CL1", style: "tap" } }
const mutants = [
  { name: "bare-crash-report", target: "CL1", file: CORE, edits: [["const crashed = (m) => defect(defectReport(wire.name, m));", "const crashed = (m) => defect(m);"]],
    expect: "in other words than defectReport's (bare)" }
]
const args = process.argv.slice(2)
// (`--check`: each mutant's edits as a run applies them, the core's `checkEdits`, ticket 315)
if (args.includes("--check")) process.exit(checkEdits({ title: "cluster crash-report mutants", root, mutants }))
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-crash-report-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "bare-crash-report": ["CR-CL1 Cluster"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster crash-report", root, logDir, folders: ["dist", "test", "node_modules/shem"], targets, mutants, timeout: 120_000 }))
