// The mutant of ticket 27's control over the calls the killed runner was not running (ticket 499), applied to a
// private copy of the built provider (dist/src/shem-cluster.js; ../../shem/test/mutant-run.mjs), caught only when its
// check fails in its own words:
// - `run-again-every-element`: a function call's run numbers each element it sends to its caller as a later run: an
//   actor forwarding it hears a later run at its second element and ends the call interrupted, though no runner it
//   ran on died and no shard of it moved ("ended interrupted (its shards"). The control accepts interruption of a call not on the killed runner only where a shard
//   of its moved between the runners that stayed as the killed one left the assignment.
// Its check is ticket 27's liveness verdict (`report`, gates.ts); its safety verdict passes. A control runs the target
// unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that each edit applies once.
// Run after `npm run build`: node test/ticket27-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const NAME = "ticket 27: a streaming call whose runner dies mid-stream is heard as one run (each element once, then its end) or as interruption, never two runs spliced (a function's caller, and an actor forwarding it)"
const targets = { T27: { test: "dist/test/ticket27.js", check: `${NAME}: liveness`, style: "tap" } }
const mutants = [
  { name: "run-again-every-element", target: "T27", file: "dist/src/shem-cluster.js",
    edits: [["w.t === \"end\") ? { ...w, run: r } : w)", "w.t === \"end\") ? { ...w, run: r + n } : w)"]],
    expect: "ended interrupted (its shards" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-ticket27-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "run-again-every-element": ["ticket 27"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster ticket27", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 240_000 }))
