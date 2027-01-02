// The mutants of ticket 478's check (test/gone-runner.ts), applied to the built source (dist/src) in a private copy of
// the package (../../shem/test/mutant-run.mjs), each caught only in its own words:
// - `gone-unheard`: a runner whose connection is gone is left as it was, as before ticket 478: its process alive, it
//   keeps its shards (GR-1 "did not stop");
// - `locks-kept`: its release leaves its shard locks in the file: another runner takes them only once the lease has
//   passed (GR-1 "still in the file");
// - `registration-kept`: its release leaves its registration: it stays among the runners the shards are shared among
//   until its heartbeat is past the lease (GR-1 "still in the file").
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/gone-runner-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const GR1 = "GR-1 a runner whose connection is gone stops and its shards are released"
const JS = "dist/src/shem-cluster.js"
const targets = { gr: { test: "dist/test/gone-runner.js", check: "GR-1", style: "tap" } }
const mutants = [
  { name: "gone-unheard", target: "gr", file: JS, edits: [["        f.db.onGone((why) => {\n", "        void ((why) => {\n"]], expect: "did not stop" },
  { name: "locks-kept", target: "gr", file: JS, edits: [["begin immediate; delete from cluster_locks where address = '${q}'; ", "begin immediate; "]], expect: "still in the file" },
  { name: "registration-kept", target: "gr", file: JS, edits: [["delete from cluster_runners where address = '${q}'; delete from shem_runner", "delete from shem_runner"]], expect: "still in the file" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-gone-runner-mutants-${process.pid}`)
const EXACT = { "gone-unheard": [GR1], "locks-kept": [GR1], "registration-kept": [GR1] }
process.exit(runBatch({ exact: EXACT, title: "cluster gone-runner", root, logDir, folders: ["dist", "test", "src", "node_modules/shem"], targets, mutants, timeout: 400_000 }))
