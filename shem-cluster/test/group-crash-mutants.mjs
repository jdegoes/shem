// The mutants of ticket 310's coverage of group-crash's points (test/group-crash.ts), applied to the built source
// (dist/src) in a private copy of the package (../../shem/test/mutant-run.mjs), each caught only in its own words, on
// one interrupted workload (`GROUP_CRASH_ONLY`):
// - `asked-untold`: the provider does not tell a fiber's ask for the connection (its test hook `asked`), so no write
//   is interrupted as it waits in the queue (the coverage: "queued was not met");
// - `grouped-untold`: it does not tell a member waiting for its group's commit (`grouped`), so none is interrupted
//   there (the coverage: "member was not met").
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/group-crash-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const GC = "group crash"
const JS = "dist/src/shem-cluster.js"
const targets = { gc: { test: "dist/test/group-crash.js", check: "group crash", style: "tap", env: { GROUP_CRASH_ONLY: "interrupt0" } } }
const mutants = [
  { name: "asked-untold", target: "gc", file: JS, edits: [["        leaseTesting()?.asked?.(h.fiber);\n", ""]], expect: "queued was not met" },
  { name: "grouped-untold", target: "gc", file: JS, edits: [["        leaseTesting()?.grouped?.(fiber);\n", ""]], expect: "member was not met" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-group-crash-mutants-${process.pid}`)
const EXACT = { "asked-untold": [GC], "grouped-untold": [GC] }
process.exit(runBatch({ exact: EXACT, title: "cluster group-crash", root, logDir, folders: ["dist", "test", "src", "node_modules/shem"], targets, mutants, timeout: 600_000 }))
