// The mutants of ticket 170's record before send, applied to a private copy of the built provider
// (dist/src/shem-cluster.js; ../../shem/test/mutant-run.mjs), caught only when its check fails in its own words:
// - `send-before-count`: a numbered run's sends no longer waiting for its count of runs to be written, as before
//   ticket 170 (RC1: "of a run whose count write was refused, while the write was pending");
// - `refusal-ignored`: the sends waiting for the count write to end, but going out whether it was made or refused, as
//   `writesBefore` let them before ticket 170 (RC1: "of a run whose count write was refused (").
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/run-count-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = "dist/src/shem-cluster.js"
const targets = { RC1: { test: "dist/test/run-count.js", check: "RC1", style: "tap" } }
const mutants = [
  { name: "send-before-count", target: "RC1", file: SRC, edits: [["Effect.flatMap(whenCounted, (ok) => {", "Effect.flatMap(Effect.succeed(true), (ok) => {"]],
    expect: "of a run whose count write was refused, while the write was pending" },
  { name: "refusal-ignored", target: "RC1", file: SRC, edits: [["if (!ok || answers.gaveUp) {", "if (answers.gaveUp) {"]],
    expect: "of a run whose count write was refused (" }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([from]) => readFileSync(join(root, m.file), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - run-count mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - run-count mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-run-count-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "send-before-count": ["RC1 a function run whose count of runs is refused sends nothing, and ends unanswered; the next runner runs it again, and its receipt hears that one run"],
  "refusal-ignored": ["RC1 a function run whose count of runs is refused sends nothing, and ends unanswered; the next runner runs it again, and its receipt hears that one run"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster run-count", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 120_000 }))
