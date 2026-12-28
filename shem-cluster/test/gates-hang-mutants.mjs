// The mutant of ticket 183's control read from the probe's state, applied to a private copy of the built tests
// (dist/test/gates.js; ../../shem/test/mutant-run.mjs), caught only when its check fails in its own words:
// - `commit-unheard`: the probe's completed commits are never heard, so its first commit stays in flight for as long as
//   the probe runs, as the probe child's start and first commit were under load. The control, which reads the gate only
//   from completed commits, none in flight, fails as such, not by a window ("the probe completed no commit on the
//   free file").
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/gates-hang-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const GATES = "dist/test/gates.js"
const targets = { gatesHang: { test: "dist/test/gates-hang.js", check: "gates: a frozen storage", style: "tap" } }
const mutants = [
  { name: "commit-unheard", target: "gatesHang", file: GATES, edits: [['else if (l.startsWith("e ")) {', 'else if (l.startsWith("e-unheard ")) {']],
    expect: "the probe completed no commit on the free file" }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([from]) => readFileSync(join(root, m.file), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - gates-hang mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - gates-hang mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-gates-hang-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "commit-unheard": ["gates"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster gates-hang", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 120_000 }))
