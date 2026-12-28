// The mutant of ticket 185's numbered polls, applied to a private copy of the built tests (dist/test/audit6-caller.js;
// ../../shem/test/mutant-run.mjs), caught only when its check fails in its own words:
// - `count-held`: the caller counts the poll it holds as sent, so the polls it says it sent before its hold are not
//   the polls the record answered (audit 6: "its caller sent before its hold"). A control that took the count for a
//   sample, not a number, would not see it.
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/audit6-stall-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const CALLER = "dist/test/audit6-caller.js"
const targets = { A6a: { test: "dist/test/audit6-stall.js", check: "audit 6 (Cluster): a caller stalled past its lease", style: "tap" } }
const mutants = [
  { name: "count-held", target: "A6a", file: CALLER, edits: [["        if (!said) {\n            said = true;", "        if (!said) {\n            sent++;\n            said = true;"]],
    expect: "its caller sent before its hold" }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([from]) => readFileSync(join(root, m.file), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - audit6-stall mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - audit6-stall mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-audit6-stall-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "count-held": ["audit 6"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster audit6-stall", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 240_000 }))
