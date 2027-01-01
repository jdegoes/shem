// The mutant of shard-move's liveness gate (ticket 457), applied to a private copy of the built test application
// (dist/test/ticket27-app.js; ../../shem/test/mutant-run.mjs), caught only when its check fails in its own words:
// - `stream-stalled`: the function's run waits for ever before its first element (the calls neither hear one nor
//   end): on a storage the probe does not find saturated, the first elements' gate (`K_FIRST`) is missed, a liveness
//   failure ("not done within its gate"), not a no-verdict. Before ticket 457 the wait was a fixed 15 s with no probe,
//   so a slow disk's miss read as this mutant's.
// Its check is shard-move's liveness verdict (`report`, gates.ts); its safety verdict passes. A control runs the
// target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that each edit applies
// once. Run after `npm run build`: node test/shard-move-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const NAME = "shard move: a runner joining while streaming calls run moves shards mid-call, and each call is still heard as one run (each element once, then its end) or as interruption, never two runs spliced"
const targets = { SM: { test: "dist/test/shard-move.js", check: `${NAME}: liveness`, style: "tap" } }
const mutants = [
  { name: "stream-stalled", target: "SM", file: "dist/test/ticket27-app.js", edits: [["await new Promise((r) => setTimeout(r, GAP));", "await new Promise(() => { });"]],
    expect: "not done within its gate" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-shard-move-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "stream-stalled": ["shard move"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster shard-move", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 240_000 }))
