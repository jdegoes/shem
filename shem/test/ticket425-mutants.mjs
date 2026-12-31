// The mutants of ticket 425 on memory, judged by test/ticket425.ts (built, dist/test/ticket425.js) in its own words:
// - key-freed-at-once: a call one per key whose every caller left has its key's mark taken out at once, as before
//   (internal/local.ts, `fnCallerLeft`): T425-2 (a second run begins beside the first, still in its part).
// - clock-from-call: a waiting call answered RunUnended one bound after its own call, not after the run was asked to
//   stop (the timer's `due`): T425-2 (due past the run's bound).
// - stop-returns-early: the provider's stop does not wait for its runs' ends (`stop`): T425-3 (the close returns while
//   the run is still in its part).
// - unreported: a run asked to stop is never reported (`unended`): T425-1 and T425-3 (no report at the bounds).
// On a private copy of the package (test/mutant-run.mjs): a control first, the checks unmutated. Self-test: a mutant
// that drops a defect's log line (no check here reads it) must leave T425-1 passing and be reported not caught.
// Run after `npm run build`: node test/ticket425-mutants.mjs [log dir]. Exits 1 when one is not caught or does not
// apply, 2 when the control fails.
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `ticket425-mutants-${process.pid}`)
const local = "dist/src/shem/internal/local.js"
const test = "dist/test/ticket425.js"
const targets = { port: { test, check: "T425-1", style: "tap" }, key: { test, check: "T425-2", style: "tap" }, stop: { test, check: "T425-3", style: "tap" } }
const mutants = [
  { name: "key-freed-at-once", target: "key", file: local, edits: [["        r.leaving = Date.now();\n", "        if (this.fnRuns.get(r.rk) === r)\n            this.fnRuns.delete(r.rk);\n"]], expect: "no second run began beside the first" },
  { name: "clock-from-call", target: "key", file: local, edits: [["                const due = Math.max(came, left + this.midCallBound);", "                const due = came + this.midCallBound;"]], expect: "not counted from the call" },
  { name: "stop-returns-early", target: "stop", file: local, edits: [["        return ends.length === 0 ? undefined : Promise.all(ends).then(() => undefined);", "        void ends;\n        return undefined;"]], expect: "the close returned while the run was still in its part" },
  { name: "unreported", target: "port", file: local, edits: [["        const timer = setInterval(() => { this.fork(Effect.logWarning(runUnendedWords(name, handle, Date.now() - since, held))); }, this.midCallBound);", "        const timer = setInterval(() => { void since; }, this.midCallBound);"]], expect: "was not reported at each mid-call bound" },
  { name: "self-test-wrong-target", target: "port", file: local, edits: [["            this.defect(`no implementation for function ${wire.name}`);", "            void wire;"]], expect: "never", selfTest: true }
]
// (each mutant's exact set of failing checks, as a run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "key-freed-at-once": ["T425-2 a call one per key whose only caller left keeps its key until its run has ended"],
  "clock-from-call": ["T425-2 a call one per key whose only caller left keeps its key until its run has ended"],
  "stop-returns-early": ["T425-3 the provider's scope closing while a run is in an uninterruptible part waits for its end, reporting it at each bound"],
  "unreported": ["T425-1 an actor's function call cut while its run is in an uninterruptible part is reported at each mid-call bound, its port held, until it ends", "T425-3 the provider's scope closing while a run is in an uninterruptible part waits for its end, reporting it at each bound"]
}
process.exit(runBatch({ exact: EXACT, title: "ticket425", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
