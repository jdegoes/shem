// The mutants of the same-key law on Effect Cluster (decision 714), each applied to the built code and judged by
// test/same-key.ts:
// - call-unmarked: a call from Effect code is opened without `keyed` (dist/src/shem-cluster.js's `openCall`), so the
//   actor runs it again: CSK1 cluster effect hears a second run after the end.
// - submit-unmarked: a submission is sent without `keyed` (`submit`): CSK5 cluster effect's submission runs again.
// - trigger-unmarked: a trigger is sent without `keyed` (the provider's `trigger`, ticket 141): CSK6 cluster header's
//   triggers run apart from the call with their key.
// - timer-unmarked: the same, judged by CSK7 cluster effect: both timers with one key run.
// Each runs on a private copy of the package (code/shem/test/mutant-run.mjs): a control first, unmutated, and a
// mutant caught only when its check fails in its own words (`expect`). Self-test: the submission unmarked, judged by
// CSK1 (no submission), must be reported not caught.
// Run after `npm run build` (npm test does): node test/same-key-mutants.mjs [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `cluster-same-key-mutants-${process.pid}`)
const JS = "dist/src/shem-cluster.js"
// (each target run alone, `SHEM_SAME_KEY_ONLY`: the file's other checks are no part of its verdict)
const tap = (check) => ({ test: "dist/test/same-key.js", check, style: "tap", env: { SHEM_SAME_KEY_ONLY: check } })
const targets = { CSK1: tap("CSK1 cluster effect:"), CSK5: tap("CSK5 cluster effect:"), CSK6: tap("CSK6 cluster header:"), CSK7: tap("CSK7 cluster effect:") }
const SUBMIT = [["keyed === true ? retentionFor(asked, retention, maxRetention) : undefined)", "undefined)"]]
const TRIGGER = [["...(keyed === true && key !== undefined ? { keyed: retention } : {}) };", "...({}) };"]]
const mutants = [
  { name: "call-unmarked", target: "CSK1", file: JS, edits: [["...(keyed ? { keyed: retention } : {}) };", "...({}) };"]], expect: "the kept end, not a second run" },
  { name: "submit-unmarked", target: "CSK5", file: JS, edits: SUBMIT, expect: "a submission with the key hears the kept end" },
  { name: "trigger-unmarked", target: "CSK6", file: JS, edits: TRIGGER, expect: "a call with the triggers' key" },
  { name: "timer-unmarked", target: "CSK7", file: JS, edits: TRIGGER, expect: "two timed calls with one key: one ran" },
  { name: "self-test-wrong-target", target: "CSK1", file: JS, edits: SUBMIT, expect: "the kept end, not a second run", selfTest: true }
]
process.exit(runBatch({ title: "cluster same-key", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
