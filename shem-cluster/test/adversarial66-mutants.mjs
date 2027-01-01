// The mutant of ADV66-1's fix (decision 249), applied to a private copy of the built provider (dist/src/shem-cluster.js;
// ../../shem/test/mutant-run.mjs), caught only when its check fails in its own words:
// - `url-from-host`: the runner's HTTP port building its request's URL from the Host header and the raw target,
//   outside any `try`, as before the fix: the absolute-form request throws an uncaught TypeError in the server's
//   callback, and ADV66-1's raw request ends at it, never answered ("absolute-form: uncaught").
// ADV66-1 runs alone (`ADV66_ONLY`), so the run is not judged on ADV66-2's cross-runner timing (ticket 105). A control
// runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that each edit
// applies once. Run after `npm run build`: node test/adversarial66-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = "dist/src/shem-cluster.js"
const targets = { ADV1: { test: "dist/test/adversarial66.js", check: "ADV66-1", style: "tap", env: { ADV66_ONLY: "ADV66-1" } } }
const mutants = [
  { name: "url-from-host", target: "ADV1", file: SRC,
    edits: [['try {\n            if (!path.startsWith("/"))\n                throw new Error("not a path");\n            url = new URL(`http://localhost${path}`);\n        }\n        catch {\n            res.writeHead(400).end();\n            return;\n        }', "url = new URL(`http://${req.headers.host}${req.url}`);"]],
    expect: "absolute-form: uncaught" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-adversarial66-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "url-from-host": ["ADV66-1 a request target the Node adapter cannot parse is answered, and does not crash the runner"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster adversarial66", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 180_000 }))
