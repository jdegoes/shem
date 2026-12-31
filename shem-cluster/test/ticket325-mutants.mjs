// The mutants of ticket 325's checks (test/ticket325.ts), applied to the built tests (dist/test) in a private copy of
// the package (../../shem/test/mutant-run.mjs), each caught only in its own words:
// - `failure-unsaid`: a child runner's failure is not reported (`child-runner.ts` as before: `Effect.runFork` alone),
//   so a child whose start found the write lock held ends exit 0, saying nothing ("the child's exit: 0/null").
// - `state-unnamed`: the control names no runner's state, only the shards each holds, as before ("the runner never
//   started is not named").
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/ticket325-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const targets = { cr1: { test: "dist/test/ticket325.js", check: "CR325-1", style: "tap" }, cr2: { test: "dist/test/ticket325.js", check: "CR325-2", style: "tap" } }
const mutants = [
  { name: "failure-unsaid", target: "cr1", file: "dist/test/child-runner.js",
    edits: [["    if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {\n", "    if (false) {\n"]],
    expect: "the child's exit: 0/null" },
  { name: "state-unnamed", target: "cr2", file: "dist/test/shards.js",
    edits: [["${(held.get(r) ?? 0) === 0 ? ` (${runnerState(sqlite, r)})` : \"\"}", ""]],
    expect: "the runner never started is not named" }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([from]) => readFileSync(join(root, m.file), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - ticket325 mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - ticket325 mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-ticket325-mutants-${process.pid}`)
const EXACT = {
  "failure-unsaid": ["CR325-1 a child runner whose start finds the file's write lock held past its bound exits 70 naming the lock, and the control reads why"],
  "state-unnamed": ["CR325-2 the control that waits for the shards names a runner holding none"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster ticket325", root, logDir, folders: ["dist", "test", "node_modules/shem"], targets, mutants, timeout: 180_000 }))
