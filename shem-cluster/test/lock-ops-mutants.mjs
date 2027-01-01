// The mutant of LO20's fencing (ticket 457), applied to a private copy of the built provider (dist/src/shem-cluster.js;
// ../../shem/test/mutant-run.mjs), caught only when its check fails in its own words:
// - `release-keeps-generation`: an acquire moves a shard's generation on only when another runner took it last, not
//   when this runner released it since: the take after a release and a new acquire answers the old generation
//   ("after a release and a new acquire the take answered generation 5, not 6").
// LO20 runs alone (`SHEM_LOCK_OPS_ONLY`). Its controls now ask until the runner holds its shards, as Effect Cluster
// asks each interval (ticket 457: one acquire's answer missed a commit a loaded process stretched past half an
// interval). A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error.
// `--check`: only that each edit applies once. Run after `npm run build`: node test/lock-ops-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = "dist/src/shem-cluster.js"
const targets = { LO20: { test: "dist/test/lock-ops.js", check: "LO20", style: "tap", env: { SHEM_LOCK_OPS_ONLY: "LO20" } } }
const mutants = [
  { name: "release-keeps-generation", target: "LO20", file: SRC,
    edits: [["and (taker != ?${dead.length > 0 ? ` or shard in (${quoted(dead)})` : \"\"})`, [runner, runner]);", "and (taker != ?)`, [runner, runner]);"]],
    expect: "after a release and a new acquire the take answered generation 5, not 6" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-lock-ops-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "release-keeps-generation": ["LO20 an acquire takes the fencing generation of each shard it takes, in its own transaction"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster lock-ops", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 180_000 }))
