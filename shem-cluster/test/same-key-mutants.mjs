// The mutants of the same-key law on Effect Cluster (decisions 714 and 780, ticket 118 stage 3), each applied to the
// built code and judged by test/same-key.ts:
// - call-unmarked: a call from Effect code is opened without its scope (dist/src/shem-cluster.js's `openCall`), so the
//   actor keeps no call of its key and runs it again: CSK1 cluster effect hears a second run after the end.
// - submit-unmarked: a submission is sent without its scope (`submit`): CSK5 cluster effect's submission runs again.
// - trigger-unmarked: a trigger is sent without its scope (the provider's `trigger`, ticket 141): CSK6 cluster header's
//   triggers run apart from the call with their key.
// - timer-unmarked: the same, judged by CSK7 cluster effect: both timers with one key run.
// - bounds-unread: the transport gives the actors no table bounds, so each table holds the default 1024 calls: CSK4
//   cluster effect's evicted call is answered from the table; and, judged by CSK9, nothing is evicted, so no watermark
//   refuses the actor's request first sent before (bounds-unread-watermark).
// - bounds-default: the provider builds with the default bounds, not `ShemProvider.CallTableBounds`'s: CSK4 cluster
//   http's evicted call is answered from the table.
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
const targets = {
  CSK1: tap("CSK1 cluster effect:"), CSK4: tap("CSK4 cluster effect:"), CSK4http: tap("CSK4 cluster http:"), CSK5: tap("CSK5 cluster effect:"),
  CSK6: tap("CSK6 cluster header:"), CSK7: tap("CSK7 cluster effect:"), CSK9: tap("CSK9 cluster effect:")
}
const SUBMIT = [["handle, key, done, true, keyed === true)", "handle, key, done, true, false)"]]
const TRIGGER = [['...(keyed === true && key !== undefined ? { scope: "" } : {}) };', "...({}) };"]]
const UNREAD = [["tableBounds: () => tableBounds,", ""]]
const mutants = [
  { name: "call-unmarked", target: "CSK1", file: JS, edits: [['...(keyed ? { scope: "" } : {}) }));', "...({}) }));"]], expect: "the kept end, not a second run" },
  { name: "submit-unmarked", target: "CSK5", file: JS, edits: SUBMIT, expect: "a submission with the key hears the kept end" },
  { name: "trigger-unmarked", target: "CSK6", file: JS, edits: TRIGGER, expect: "a call with the triggers' key" },
  { name: "timer-unmarked", target: "CSK7", file: JS, edits: TRIGGER, expect: "two timed calls with one key: one ran" },
  { name: "bounds-unread", target: "CSK4", file: JS, edits: UNREAD, expect: "evicted, with no first send given: the same key runs again" },
  { name: "bounds-unread-watermark", target: "CSK9", file: JS, edits: UNREAD, expect: "is refused unrun" },
  { name: "bounds-default", target: "CSK4http", file: JS, edits: [["checkTableBounds(yield* ShemProvider.CallTableBounds)", "checkTableBounds(ShemProvider.CallTableBounds.defaultValue())"]], expect: "evicted, with no first send given: the same key runs again" },
  { name: "self-test-wrong-target", target: "CSK1", file: JS, edits: SUBMIT, expect: "the kept end, not a second run", selfTest: true }
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "bounds-default": ["CSK4 cluster http"],
  "bounds-unread": ["CSK4 cluster effect"],
  "bounds-unread-watermark": ["CSK9 cluster effect"],
  "call-unmarked": ["CSK1 cluster effect"],
  "submit-unmarked": ["CSK5 cluster effect"],
  "timer-unmarked": ["CSK7 cluster effect"],
  "trigger-unmarked": ["CSK6 cluster header"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster same-key", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
