// The mutants of RAE1's stop (ticket 477), RAE2's answer from the table (ticket 500) and RAE3's stop at a caller's
// record (ticket 505), applied to a private copy of the built provider (dist/src/shem-cluster.js;
// ../../shem/test/mutant-run.mjs), caught only when its check fails in its own words:
// - `stray-run-unstopped`: an element of a function call's run for a request the actor no longer waits on is dropped
//   and its run left going, as before ticket 477: a run again after its caller heard the end holds until its runner
//   stops ("a run again after its caller heard the end was not stopped");
// - `kept-runs-again`: a call one per key whose `Run` is delivered again after its end was recorded in its table runs
//   again instead of being answered with the kept end: the run again answers a caller's record that heard the end, and
//   holds unheard ("a call one per key ran again after its caller's record heard its end");
// - `late-run-unstopped`: an element of a run that comes to a caller's record after it heard its end, or was
//   collected, is dropped and its run left going, as before ticket 505: a call one per key whose table refused its end
//   runs again when its `Run` is delivered again, and holds unheard ("a run again after its caller's record heard its
//   end was not stopped").
// Each check is its target's liveness verdict (`report`, gates.ts); its safety verdict passes. A control runs the target
// unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that each edit applies once.
// Run after `npm run build`: node test/run-after-end-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const NAME = "RAE1 a function call's run that runs again after its caller heard the first run's end is stopped, and its count of runs goes"
const NAME2 = "RAE2 a call one per key whose caller's record heard its run's end does not run again when its Run is delivered again"
const NAME3 = "RAE3 a call one per key whose table refused its end, its caller's record having heard it, is stopped if it runs again"
const targets = {
  RAE1: { test: "dist/test/run-after-end.js", check: `${NAME}: liveness`, style: "tap" },
  RAE2: { test: "dist/test/run-after-end-keyed.js", check: `${NAME2}: liveness`, style: "tap" },
  RAE3: { test: "dist/test/run-after-refused-end.js", check: `${NAME3}: liveness`, style: "tap" }
}
const mutants = [
  { name: "stray-run-unstopped", target: "RAE1", file: "dist/src/shem-cluster.js",
    edits: [["strayRun = w.t === \"element\" && w.toCaller && w.run !== undefined && calledOf === undefined;", "strayRun = false;"]],
    expect: "a run again after its caller heard the end was not stopped" },
  { name: "kept-runs-again", target: "RAE2", file: "dist/src/shem-cluster.js",
    edits: [["if (a.tag === \"new\") {", "if (a.tag === \"new\" || a.tag === \"kept\") {"]],
    expect: "a call one per key ran again after its caller's record heard its end" },
  { name: "late-run-unstopped", target: "RAE3", file: "dist/src/shem-cluster.js",
    edits: [["const lateRun = late !== undefined && late.t === \"element\" && late.toCaller ? runOf(payload.id) : undefined;", "const lateRun = undefined;"]],
    expect: "a run again after its caller's record heard its end was not stopped" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-run-after-end-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "stray-run-unstopped": [NAME],
  "kept-runs-again": [NAME2],
  "late-run-unstopped": [NAME3]
}
process.exit(runBatch({ exact: EXACT, title: "cluster run-after-end", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 240_000 }))
