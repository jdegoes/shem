// The mutant of ticket 456's check (test/reset-missed.ts), applied to the built source (dist/src) in a private copy of
// the package (../../shem/test/mutant-run.mjs), caught only in its own words:
// - `reset-not-with-take`: the take of a shard no longer clears what its last holder read (the statement in
//   `acquiringOf`'s transaction skipped), as before ticket 456. With Effect Cluster's own reset lost
//   (`resetMissedForTesting`), the calls the killed runner read are never run again ("its reads not read again").
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// the edit applies once. Run after `npm run build`: node test/reset-missed-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
// (the check is its liveness line: `report` prints its safety, which no mutant here touches, on a line of its own)
const NAME = "RM-1 a runner taking a dead runner's shards runs the calls the dead one read and had not processed, though Effect Cluster's reset of its reads was lost"
const targets = { rm1: { test: "dist/test/reset-missed.js", check: `${NAME}: liveness`, style: "tap" } }
const mutants = [
  { name: "reset-not-with-take", target: "rm1", file: "dist/src/shem-cluster.js",
    edits: [["if (messages.length > 0)\n", "if (false)\n"]],
    expect: "its reads not read again" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-reset-missed-mutants-${process.pid}`)
const EXACT = {
  "reset-not-with-take": [NAME]
}
process.exit(runBatch({ exact: EXACT, title: "cluster reset-missed", root, logDir, folders: ["dist", "test", "node_modules/shem"], targets, mutants, timeout: 400_000 }))
