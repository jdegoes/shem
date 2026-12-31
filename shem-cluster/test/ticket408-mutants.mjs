// The mutant of ticket 408's T408-1 (test/ticket408.ts), applied to the built provider (dist/src/shem-cluster.js) in a
// private copy of the package (../../shem/test/mutant-run.mjs), caught only in its own words:
// - `clock-read-twice`: `trigger` turns the delay back into a time against a second read of the clock, as before the
//   fix, so a tick between the reads keeps the call 1 ms late ("1 ms off").
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// the edit applies once. Run after `npm run build`: node test/ticket408-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const PROVIDER = "dist/src/shem-cluster.js"
const targets = { t408: { test: "dist/test/ticket408.js", check: "T408-1", style: "tap" } }
const mutants = [
  { name: "clock-read-twice", target: "t408", file: PROVIDER, edits: [["                const due = now + delay;\n", "                const due = Date.now() + delay;\n"]],
    expect: "(1 ms off)" }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([from]) => readFileSync(join(root, m.file), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - ticket408 mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - ticket408 mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-ticket408-mutants-${process.pid}`)
const EXACT = { "clock-read-twice": ["T408-1 an actor's call triggered at a time is kept at exactly that time, the clock ticking between its reads"] }
process.exit(runBatch({ exact: EXACT, title: "cluster ticket408", root, logDir, folders: ["dist", "test", "node_modules/shem"], targets, mutants, timeout: 120_000 }))
