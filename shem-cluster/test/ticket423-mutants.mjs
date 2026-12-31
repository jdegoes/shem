// The mutants of ticket 423's checks (test/ticket423.ts), applied to the built provider (dist/src/shem-cluster.js) in a
// private copy of the package (../../shem/test/mutant-run.mjs), each caught only in its own words:
// - `probe-from-nothing`: the probe answers from the last heartbeat that ended alone, `-Infinity` before any has, as
//   before the fix, so a runner's first probe fails ("the first probe, before any answer was due, failed"), and T423-2's probe within
//   its registration's bound with it.
// - `registration-not-asked`: a registration is not counted as the runner's first ask, so the bound runs from the
//   first probe after it ("past the bound since the registration began, nothing answered, succeeded").
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// the edit applies once. Run after `npm run build`: node test/ticket423-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const PROVIDER = "dist/src/shem-cluster.js"
const targets = { t1: { test: "dist/test/ticket423.js", check: "T423-1", style: "tap" }, t2: { test: "dist/test/ticket423.js", check: "T423-2", style: "tap" } }
const mutants = [
  { name: "probe-from-nothing", target: "t1", file: PROVIDER, edits: [["                    const since = beat === -Infinity ? firstAsked : beat;\n", "                    const since = beat;\n"]],
    expect: "the first probe, before any answer was due, failed" },
  { name: "registration-not-asked", target: "t2", file: PROVIDER, edits: [["            firstAsked = Math.min(firstAsked, start);\n", ""]],
    expect: "past the bound since the registration began, nothing answered, succeeded" }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([from]) => readFileSync(join(root, m.file), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - ticket423 mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - ticket423 mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-ticket423-mutants-${process.pid}`)
const EXACT = {
  "probe-from-nothing": ["T423-1 a runner's first probe, nothing answered yet, succeeds, and fails once the bound has passed since it", "T423-2 a registration held"],
  "registration-not-asked": ["T423-2 a registration held"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster ticket423", root, logDir, folders: ["dist", "test", "node_modules/shem"], targets, mutants, timeout: 120_000 }))
