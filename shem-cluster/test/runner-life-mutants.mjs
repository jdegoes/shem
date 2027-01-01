// The mutant of RL1's judgement (ticket 123), applied to a private copy of the built provider (dist/src/shem-cluster.js;
// ../../shem/test/mutant-run.mjs), caught only when its check fails in its own words:
// - `same-process-dead`: a runner of this process judged dead whatever its lease keeping, so A takes B's shard while B
//   lives, its lock past the lease ("A took the shard of B").
// RL1 runs alone (`SHEM_RUNNER_LIFE_ONLY`). Its control now asks until B holds its shard, as Effect Cluster asks each
// interval (ticket 457: one acquire's answer missed a commit a busy disk stretched past half an interval). A control
// runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that each edit
// applies once. Run after `npm run build`: node test/runner-life-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = "dist/src/shem-cluster.js"
const targets = { RL1: { test: "dist/test/runner-life.js", check: "RL1", style: "tap", env: { SHEM_RUNNER_LIFE_ONLY: "RL1" } } }
const mutants = [
  { name: "same-process-dead", target: "RL1", file: SRC, edits: [['return Effect.succeed(runnerLeases.get(address)?.life === true ? "alive" : "dead");', 'return Effect.succeed("dead");']],
    expect: "A took the shard of B" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-runner-life-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "same-process-dead": ["RL1 two runners in one process"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster runner-life", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 180_000 }))
