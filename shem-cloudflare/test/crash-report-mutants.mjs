// The mutant of ticket 173's one crash report over the wire, on cloudflare-local (Miniflare), judged by
// test/end-parity.mjs's CF-EP2 on a private copy of this package with its copy of core (node_modules/shem, which the
// copy's Worker is bundled with; ../../shem/test/mutant-run.mjs), caught only when CF-EP2 fails in its own words:
// - `bare-crash-report`: core's `executeCall` reports a crash of its function's implementation as the Cause's bare
//   text, the function unnamed, as before ticket 173 (CF-EP2: "in other words than defectReport's (bare)"). Core's
//   test/crash-report-mutants.mjs judges it on memory, Cluster's on a runner.
// The edited file runs inside workerd, where no file is written: it is marked by the line it logs, which end-parity.mjs
// prints (`markByLog`). A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error.
// Run after `npm run build` (npm test does): node test/crash-report-mutants.mjs [log dir]. Prints `ok - ...` or
// `not ok - ...`; exits 1 when the mutant is not caught or does not apply, 2 when the control fails. Without a log dir,
// its logs go in one under TMPDIR, removed when every verdict is right and kept, and named, otherwise.
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const given = process.argv[2]
const logDir = given ?? join(tmpdir(), `crash-report-mutants-${process.pid}`)
// (its copy has no core beside it: core's table of ends named, ../shem/test/end-parity.json, unmutated data)
const targets = { EP2: { test: "test/end-parity.mjs", check: "CF-EP2", style: "tap", markByLog: true, env: { SHEM_END_PARITY_TABLE: join(root, "..", "shem", "test", "end-parity.json") } } }
const mutants = [
  { name: "bare-crash-report", target: "EP2", file: "node_modules/shem/dist/src/shem/internal/execute.js", edits: [["const crashed = (m) => defect(defectReport(wire.name, m));", "const crashed = (m) => defect(m);"]],
    expect: "in other words than defectReport's (bare)" }
]
// (each mutant's exact set of failing checks, as a run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "bare-crash-report": ["CF-EP2 Cloudflare"]
}
const code = runBatch({ exact: EXACT, title: "crash-report", root, logDir, folders: ["src", "test", "node_modules/shem"], targets, mutants, timeout: 300_000 })
if (given === undefined && code === 0) rmSync(logDir, { recursive: true, force: true })
else console.log(`# crash-report mutants: logs in ${logDir}`)
process.exit(code)
