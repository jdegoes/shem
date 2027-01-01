// The mutants of ticket 474's checks (test/conn-gone.ts), applied to the built source (dist/src) in a private copy of
// the package (../../shem/test/mutant-run.mjs), each caught only in its own words:
// - `gone-kept`: a call its worker does not answer in time leaves the connection as it was, as before ticket 474:
//   each later call waits its own wait again (CG-1, CG-2 "not at once");
// - `late-taken`: a call is made on a connection already gone, waiting for an answer that cannot come (CG-1, CG-2
//   "not at once").
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/conn-gone-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const CG1 = "CG-1 a call its worker does not answer in time leaves the connection gone"
const CG2 = "CG-2 a store whose connection is gone fails its writes and deletes at once, naming it, and its close ends"
const JS = "dist/src/shem-cluster.js"
const targets = { cg: { test: "dist/test/conn-gone.js", check: "CG-1", style: "tap" } }
const mutants = [
  {
    name: "gone-kept", target: "cg", file: JS,
    edits: [["            drop(new Error(`the SQLite worker of ${path} did not answer a call in ${wait} ms: its connection is gone`));\n            throw gone;\n",
      "            throw new Error(`the SQLite worker of ${path} did not answer a call in ${wait} ms: its connection is gone`);\n"]],
    expect: "not at once"
  },
  {
    name: "late-taken", target: "cg", file: JS,
    edits: [["        if (gone !== undefined)\n            throw gone;\n        if (pending.length > 0)\n", "        if (pending.length > 0)\n"]],
    expect: "not at once"
  }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-conn-gone-mutants-${process.pid}`)
const EXACT = { "gone-kept": [CG1, CG2], "late-taken": [CG1, CG2] }
process.exit(runBatch({ exact: EXACT, title: "cluster conn-gone", root, logDir, folders: ["dist", "test", "src", "node_modules/shem"], targets, mutants, timeout: 400_000 }))
