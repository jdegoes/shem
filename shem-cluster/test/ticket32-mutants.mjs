// The mutant of T32-15's retry within the retention (test/ticket32.ts, ticket 457), applied to a private copy of the
// built provider (dist/src/shem-cluster.js; ../../shem/test/mutant-run.mjs), caught only when its check fails in its
// own words:
// - `ended-not-attached`: an attach by receipt to an invocation whose end is stamped finds no record, its deadline
//   ahead or not: a retry after the call ended, begun before the record's deadline, hears ReceiptNotFound ("the retry
//   within the retention").
// Only T32-15 runs (`SHEM_T32_ONLY`); its Cluster world is the provider mutated, memory's and SQLite's pass. A control
// runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that each edit
// applies once. Run after `npm run build`: node test/ticket32-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const NAME = "T32-15 Cluster"
const targets = { T32_15: { test: "dist/test/ticket32.js", check: NAME, style: "tap", env: { SHEM_T32_ONLY: "T32-15" } } }
const mutants = [
  { name: "ended-not-attached", target: "T32_15", file: "dist/src/shem-cluster.js",
    edits: [["                if (until !== undefined && until <= Date.now())\n                    return undefined;", "                if (until !== undefined)\n                    return undefined;"]],
    expect: "the retry within the retention" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-ticket32-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "ended-not-attached": [NAME]
}
process.exit(runBatch({ exact: EXACT, title: "cluster ticket32", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 240_000 }))
