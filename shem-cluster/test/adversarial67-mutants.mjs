// The mutant of ADV67-1's fix (decision 250), applied to a private copy of the built provider (dist/src/shem-cluster.js;
// ../../shem/test/mutant-run.mjs), caught only when its check fails in its own words:
// - `url-resolved`: the runner's HTTP port resolving its request's path against an origin, as before the fix, not
//   appending it: `//adv67box/arg%3A/get` is read as host `adv67box`, and the doubled request is answered 404
//   ("doubled: answered").
// ADV67-1 runs alone (`ADV67_ONLY`), so the run is not judged on ADV67-2's timing (ticket 457). A control runs the
// target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that each edit applies
// once. Run after `npm run build`: node test/adversarial67-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = "dist/src/shem-cluster.js"
const targets = { ADV1: { test: "dist/test/adversarial67.js", check: "ADV67-1", style: "tap", env: { ADV67_ONLY: "ADV67-1" } } }
const mutants = [
  { name: "url-resolved", target: "ADV1", file: SRC, edits: [["url = new URL(`http://localhost${path}`);", 'url = new URL(path, "http://localhost");']],
    expect: "doubled: answered" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-adversarial67-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "url-resolved": ["ADV67-1 a path with an empty first segment is routed as Http.handler routes it"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster adversarial67", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 180_000 }))
