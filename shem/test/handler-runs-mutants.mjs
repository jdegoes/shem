// The mutants of a turn's one handler run (ticket 522), each applied to the built code and judged by
// test/handler-runs.ts:
// - recomputed: a turn's reaction is never reused, so the handler runs for each of the engine's asks, five a turn, as
//   before (dist/src/shem/internal/implement.js): HR1 counts ten runs for two turns.
// - outputs-recomputed: only the outputs' asks run it again (implement.js): HR1 counts six for two turns.
// Each runs on a private copy of the package (test/mutant-run.mjs): a control first, unmutated, and a mutant caught
// only when its check fails in its own words (`expect`). Self-test: the defect's message changed (implement.js, a
// handler answering a key besides `state` and `do`), which no HR check reads, must be reported not caught.
// Run after `npm run build` (npm test does): node test/handler-runs-mutants.mjs [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `handler-runs-mutants-${process.pid}`)
const test = "dist/test/handler-runs.js"
const targets = { hr1: { test, check: "HR1", style: "seq" } }
const IMPLEMENT = "dist/src/shem/internal/implement.js"
const mutants = [
  { name: "recomputed", target: "hr1", file: IMPLEMENT, edits: [["        if (kept !== undefined && kept.state === ctx[\"state\"])\n            return kept.reaction;\n", ""]], expect: "add: 10" },
  { name: "outputs-recomputed", target: "hr1", file: IMPLEMENT, edits: [["const r = reactionOf(ctx, ctx.decision);", "const r = runChecked(ctx, ctx.decision);"]], expect: "add: 6" },
  { name: "self-test-defect-words", target: "hr1", file: IMPLEMENT, edits: [["a reaction is outputs, or { state, do }", "a reaction is outputs or { state, do }"]], expect: "add", selfTest: true }
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
// (a `seq` file ends at its first failure: each set is the check that failed and every one after it)
const CHECKS = [
  "HR1 a one-turn method's handler runs once a turn (two turns",
  "HR2 a method machine's start and its response each run once for their turn, and it answers as before",
  "HR3 an actor's own event handler (a timer's response) runs once for its turn, as the method that armed it did",
  "HR4 a handler that throws runs once, and its turn is still a defect that changes nothing"
]
const EXACT = { recomputed: CHECKS, "outputs-recomputed": CHECKS }
process.exit(runBatch({ exact: EXACT, title: "handler-runs", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
