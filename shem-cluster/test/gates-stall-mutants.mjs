// The mutant of ticket 324's stall clause (`withStall`), applied to a private copy of the built tests
// (dist/test/gates.js; ../../shem/test/mutant-run.mjs), caught only when its check fails in its own words:
// - `clause-always`: the first stall ever seen said, inside the probe's window or not (GS1: "a stall before the
//   window").
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/gates-stall-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = "dist/test/gates.js"
const targets = { GS1: { test: "dist/test/gates-stall.js", check: "GS1", style: "tap" } }
const mutants = [
  { name: "clause-always", target: "GS1", file: SRC, edits: [["const x = stallIn(from, to);", "const x = stalls[0];"]],
    expect: "a stall before the window" }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([from]) => readFileSync(join(root, m.file), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - gates-stall mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - gates-stall mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-gates-stall-mutants-${process.pid}`)
// (each mutant's exact set of failing checks: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "clause-always": ["GS1 a liveness miss says a storage stall its run logged inside its window, and not one before it"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster gates-stall", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 120_000 }))
