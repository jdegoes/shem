// The mutant of ticket 170's gate cut-off over a step that cannot be interrupted, applied to a private copy of the built
// tests (dist/test/gates.js; ../../shem/test/mutant-run.mjs), caught only when its check fails in its own words:
// - `step-as-child`: `within`'s step forked as the gate's child again, the gate waiting for it to end (GC1: "did not
//   return").
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/gates-close-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = "dist/test/gates.js"
const targets = { GC1: { test: "dist/test/gates-close.js", check: "GC1", style: "tap" } }
const mutants = [
  { name: "step-as-child", target: "GC1", file: SRC, edits: [["const fiber = yield* Effect.forkDetach(effect);", "const fiber = yield* Effect.forkChild(effect);"]],
    expect: "did not return" }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([from]) => readFileSync(join(root, m.file), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - gates-close mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - gates-close mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-gates-close-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "step-as-child": ["GC1 a step that cannot be interrupted is cut off at its gate, and the gate interrupted ends"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster gates-close", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 120_000 }))
