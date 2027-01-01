// The mutants of ticket 473's checks (test/no-spill.ts, and test/ticket10.ts's collection, made in chunks), applied to
// the built source (dist/src) in a private copy of the package (../../shem/test/mutant-run.mjs), each caught only in
// its own words:
// - `spill-on`: SQLite's cache spill left on: a statement larger than the cache writes the WAL during the statement, a
//   synchronous call the event loop waits for (SP-1 "during the statement", SP-2);
// - `one-chunk`: a collection stops after its first chunk: the messages past their retention beyond it are kept
//   (ticket 10's collection, at 7 messages a chunk: "are gone").
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/no-spill-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const SP1 = "SP-1 a store write larger than the page cache writes nothing to the WAL until its commit, which writes it"
const SP2 = "SP-2 a write larger than the page cache in the SQL client's transaction writes nothing to the WAL until its commit"
// (the harness names a check by its words before the first colon: each of ticket 10's is "ticket 10")
const T10 = "ticket 10"
const JS = "dist/src/shem-cluster.js"
const targets = {
  sp1: { test: "dist/test/no-spill.js", check: "SP-1", style: "tap" },
  t10: { test: "dist/test/ticket10.js", check: "ticket 10: a runner's message storage", style: "tap" }
}
const mutants = [
  { name: "spill-on", target: "sp1", file: JS, edits: [["        db.exec(\"pragma cache_spill = off\");\n", ""]], expect: "during the statement, before its commit" },
  { name: "one-chunk", target: "t10", file: JS, edits: [["deleted < chunk ? \"made\" : next()", "deleted < chunk ? \"made\" : \"made\""]], expect: "are gone" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-no-spill-mutants-${process.pid}`)
const EXACT = { "spill-on": [SP1, SP2], "one-chunk": [T10] }
process.exit(runBatch({ exact: EXACT, title: "cluster no-spill", root, logDir, folders: ["dist", "test", "src", "node_modules/shem"], targets, mutants, timeout: 400_000 }))
