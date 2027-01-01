// The mutants of ticket 462's checks (test/store-close.ts), applied to the built source (dist/src) in a private copy of
// the package (../../shem/test/mutant-run.mjs), each caught only in its own words:
// - `close-skipped`: a store's file, its last user gone, is never closed (`openFile`'s release leaves the worker's
//   connection open): SC-1 finds a connection to the file still open ("left open by the store's close").
// - `close-skipped-worker-held`: the same, with the worker thread left referenced once its file is open (the unref
//   on the open's success dropped; a worker is referenced unless unreferenced, ticket 464): the
//   child of SC-2 never ends ("something of the store kept it alive"), and SC-1 finds the file open.
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/store-close-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const SC1 = "SC-1 a store whose scope closes with a commit in flight leaves no connection to its file open"
const SC2 = "SC-2 a process whose store closed with a commit in flight ends on its own"
const targets = { sc1: { test: "dist/test/store-close.js", check: "SC-1", style: "tap" }, sc2: { test: "dist/test/store-close.js", check: "SC-2", style: "tap" } }
const closeSkipped = ["    await f.db.close();\n", "    void f;\n"]
const mutants = [
  { name: "close-skipped", target: "sc1", file: "dist/src/shem-cluster.js", edits: [closeSkipped], expect: "left open by the store's close" },
  { name: "close-skipped-worker-held", target: "sc2", file: "dist/src/shem-cluster.js",
    edits: [["        ready = true;\n        worker.unref();\n", "        ready = true;\n"], closeSkipped], expect: "something of the store kept it alive" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-store-close-mutants-${process.pid}`)
const EXACT = { "close-skipped": [SC1], "close-skipped-worker-held": [SC1, SC2] }
process.exit(runBatch({ exact: EXACT, title: "cluster store-close", root, logDir, folders: ["dist", "test", "node_modules/shem"], targets, mutants, timeout: 180_000 }))
