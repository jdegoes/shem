// The mutants of test/pre-read.ts's own setup (ticket 150), applied to a private copy of the built test
// (dist/test/pre-read.js; ../../shem/test/mutant-run.mjs), each caught only when its check fails in its own words:
// - `on-disk`: the tables on a file again, as before ticket 150, where each state's writes waited on the disk's syncs
//   and the file ran past its runner's silence deadline while the suite loaded the disk (PR3: "its tables are on
//   disk");
// - `file-stale-state`: on the file (PR4), the storage made with the plain read is asked after the second connection
//   has committed no rows, so it must answer differently from Effect Cluster's read of the rows before (PR4: "ours [],
//   Effect Cluster's").
// A control runs PR3 unmutated first; a crash, a timeout or no verdict is a harness error. Self-test: the same edit
// judged by PR1, which still passes on a file (slowly), must be reported not caught. `--check`: only that the edit
// applies once. Run after `npm run build`: node test/pre-read-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const JS = "dist/test/pre-read.js"
// (a file in the system's temporary folder, named for the process, removed as the mutated test exits)
const ON_DISK = ["const file = \":memory:\";", "const file = `${process.env.TMPDIR ?? \"/tmp\"}/shem-pre-read-mutant-${process.pid}.db`; process.on(\"exit\", () => { for (const s of [\"\", \"-wal\", \"-shm\", \"-shem-turn\"]) try { process.getBuiltinModule(\"node:fs\").rmSync(file + s, { force: true }) } catch {} });"]
const tap = (check) => ({ test: JS, check, style: "tap" })
const STALE = ["        put(st);\n        const ours", "        put(fileStates[0]);\n        const ours"]
const targets = { PR1: tap("PR1"), PR3: tap("PR3"), PR4: tap("PR4") }
const mutants = [
  { name: "on-disk", target: "PR3", file: JS, edits: [ON_DISK], expect: "its tables are on disk" },
  { name: "file-stale-state", target: "PR4", file: JS, edits: [STALE], expect: "ours [], Effect Cluster's" },
  // (self-test: on a file the answers are the same, so PR1 passes)
  { name: "self-test-wrong-target", target: "PR1", file: JS, edits: [ON_DISK], expect: "its tables are on disk", selfTest: true }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const original = readFileSync(join(root, JS), "utf8")
  const stale = mutants.filter((m) => m.edits.some(([from]) => original.split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - pre-read mutants: not found once (the test changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - pre-read mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args[0] ?? join(tmpdir(), `pre-read-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "file-stale-state": ["PR4 on a file, both reads see another connection's commits and agree", "PR4 on a file, both reads see another connection's commits and agree (21 states"],
  "on-disk": ["PR3 no disk bounds the comparison"]
}
process.exit(runBatch({ exact: EXACT, title: "pre-read", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
