// The mutants of ticket 86's checks (test/self-retake.ts, test/self-retake-order.ts), applied to the built source (dist/src) in a private copy of
// the package (../../shem/test/mutant-run.mjs), each caught only in its own words:
// - `parked-forgotten`: a stored actor is restored without the messages it kept waiting for room (its snapshot's
//   `parked`), so once its runner has taken its shard back the waiting turn is never applied and the call stops (SR1: "did not go on").
// - `no-row-only`: a take back told only by a look that found no lock row, as before ticket 582, so a release and take
//   back between two looks leave the check waiting (SR2, `self-retake-order.ts`: "was not seen taken back").
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/self-retake-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const SR1 = "SR1 a call whose runner loses its shard and takes it back goes on as its client reads"
const SR2 = "SR2 a call whose runner loses its shard and takes it back between two looks at its lock goes on as its client reads"
const JS = "dist/src/shem-cluster.js"
const targets = { sr: { test: "dist/test/self-retake.js", check: "SR1", style: "tap" }, order: { test: "dist/test/self-retake-order.js", check: "SR2", style: "tap" } }
const mutants = [
  { name: "parked-forgotten", target: "sr", file: JS, edits: [["                                parked = [...(saved.parked ?? [])];\n", "                                parked = [];\n"]], expect: "did not go on" },
  // (ticket 582: a take back told only by a look that found no lock row, as before; SR2 makes no look until it is over)
  { name: "no-row-only", target: "order", file: "dist/test/self-retake-run.js", edits: [["(gone || g > g0)", "gone"]], expect: "was not seen taken back" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-self-retake-mutants-${process.pid}`)
const EXACT = { "parked-forgotten": [SR1], "no-row-only": [SR2] }
process.exit(runBatch({ exact: EXACT, title: "cluster self-retake", root, logDir, folders: ["dist", "test", "src", "node_modules/shem"], targets, mutants, timeout: 600_000 }))
