// The mutant of ticket 386's checks (test/ticket386.ts), applied to the built provider (dist/src/shem-cluster.js) in a
// private copy of the package (../../shem/test/mutant-run.mjs), caught only in its own words:
// - `fence-refused-waits`: a refused fence leaves the call to its poll, as before the fix (`Effect.never` in the race), so
//   a call whose polls are never answered never ends ("the call had not ended"): T386-1 and T386-2 both.
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: each edit
// applies once, by the core's shared check. Run after `npm run build`: node test/ticket386-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const PROVIDER = "dist/src/shem-cluster.js"
const targets = { t1: { test: "dist/test/ticket386.js", check: "T386-1", style: "tap" } }
const mutants = [
  { name: "fence-refused-waits", target: "t1", file: PROVIDER, edits: [["                return Effect.andThen(realSleep(Math.max(0, since + testing.midCallBound - Date.now())), Effect.sync(() => unreached(handle, from, callee, since)));\n", "                return Effect.never;\n"]],
    expect: "the call had not ended" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-ticket386-mutants-${process.pid}`)
const EXACT = { "fence-refused-waits": ["T386-1 a call whose start its caller never heard ends at the first-call bound's refused fence, its mid-call bound past", "T386-2 refused at the first-call bound, a call whose start its caller never heard ends when its longer mid-call bound passes"] }
process.exit(runBatch({ exact: EXACT, title: "cluster ticket386", root, logDir, folders: ["dist", "test", "node_modules/shem"], targets, mutants, timeout: 400_000 }))
