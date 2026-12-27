// The mutants of ticket 111's commits on Effect Cluster, applied to a private copy of the built provider
// (dist/src/shem-cluster.js; ../../shem/test/mutant-run.mjs), each judged by test/turn-one-commit.ts in its own words
// ("committed alone": a write the input bound added made a commit of its own):
// - turn-alone: a turn's snapshot and marks issued one by one, not together (`TOGETHER`), each its own commit (TOC1);
// - take-alone: a function run's `~applied/` mark as it takes made at once, not with the file's next write (`SOON`)
//   (TOC2).
// A control runs the checks unmutated first; a crash, a timeout or no verdict is a harness error. Self-test: the
// take-alone edit judged by TOC1, which has no function run, must leave it passing and be reported not caught.
// `--check`: only that each edit applies once. Run after `npm run build`:
// node test/turn-one-commit-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = "dist/src/shem-cluster.js"
const test = "dist/test/turn-one-commit.js"
const targets = {
  TOC1: { test, check: "TOC1", style: "tap" },
  TOC2: { test, check: "TOC2", style: "tap" }
}
const expect = "committed alone"
const takeAlone = [["soon(() => { gate.issue(store.save(appliedAt, JSON.stringify(mark))); });", "gate.issue(store.save(appliedAt, JSON.stringify(mark)));"]]
const mutants = [
  { name: "turn-alone", target: "TOC1", file: SRC, edits: [["save: () => together(() => {", "save: () => ((body) => body())(() => {"]], expect },
  { name: "take-alone", target: "TOC2", file: SRC, edits: takeAlone, expect },
  { name: "self-test-take-alone", target: "TOC1", file: SRC, edits: takeAlone, expect, selfTest: true }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([from]) => readFileSync(join(root, m.file), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - turn-one-commit mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - turn-one-commit mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-turn-one-commit-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "take-alone": ["TOC2 Cluster on SQLite"],
  "turn-alone": ["TOC1 Cluster on SQLite", "TOC2 Cluster on SQLite"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster turn-one-commit", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
