// The mutant of ticket 186's gated stall, applied to a private copy of the built tests (dist/test/fencing-app.js;
// ../../shem/test/mutant-run.mjs), caught only when its check fails in its own words:
// - `stall-ungated`: c's stall ends at once, without waiting for its gate, as the busy wait sized from a round timed at
//   load ended early under load (fencing: "c resumed before its gate opened").
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/fencing-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const APP = "dist/test/fencing-app.js"
const targets = { fencing: { test: "dist/test/fencing.js", check: "fencing:", style: "tap" } }
const mutants = [
  { name: "stall-ungated", target: "fencing", file: APP, edits: [["while (!existsSync(gate))", "while (false && !existsSync(gate))"]],
    expect: "c resumed before its gate opened" }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([from]) => readFileSync(join(root, m.file), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - fencing mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - fencing mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-fencing-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "stall-ungated": ["fencing"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster fencing", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 180_000 }))
