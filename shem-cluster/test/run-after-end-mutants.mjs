// The mutant of RAE1's stop (ticket 477), applied to a private copy of the built provider (dist/src/shem-cluster.js;
// ../../shem/test/mutant-run.mjs), caught only when its check fails in its own words:
// - `stray-run-unstopped`: an element of a function call's run for a request the actor no longer waits on is dropped
//   and its run left going, as before ticket 477: a run again after its caller heard the end holds until its runner
//   stops ("a run again after its caller heard the end was not stopped").
// Its check is RAE1's liveness verdict (`report`, gates.ts); its safety verdict passes. A control runs the target
// unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that each edit applies once.
// Run after `npm run build`: node test/run-after-end-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const NAME = "RAE1 a function call's run that runs again after its caller heard the first run's end is stopped, and its count of runs goes"
const targets = { RAE1: { test: "dist/test/run-after-end.js", check: `${NAME}: liveness`, style: "tap" } }
const mutants = [
  { name: "stray-run-unstopped", target: "RAE1", file: "dist/src/shem-cluster.js",
    edits: [["strayRun = w.t === \"element\" && w.toCaller && w.run !== undefined && calledOf === undefined;", "strayRun = false;"]],
    expect: "a run again after its caller heard the end was not stopped" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-run-after-end-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "stray-run-unstopped": [NAME]
}
process.exit(runBatch({ exact: EXACT, title: "cluster run-after-end", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 240_000 }))
