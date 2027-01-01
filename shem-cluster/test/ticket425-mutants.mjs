// The mutants of ticket 425 on Effect Cluster, each applied to the built code (dist/src/shem-cluster.js) and judged by
// test/ticket425.ts in its own words:
// - key-told-at-once: a call one per key whose every caller left tells its table at once, as before (`leave`), not
//   once its run has ended: T425-C1 (a second run begins beside the first, still in its part).
// - attach-unbounded: a call attaching to a run asked to stop waits for its end with no bound (`Attach` while
//   "leaving"): T425-C1 (the next call does not end RunUnended: it waits past its wait, or its caller's own bound ends it Unconfirmed).
// - attach-clock-restarted: an attaching call answered RunUnended one bound after its Attach arrives, not after the
//   run was left (`due`): T425-C1 (due past the run's bound).
// - unreported: a run asked to stop is never reported (`reportingUntil`): T425-C2, its target run alone.
// On a private copy of the package (code/shem/test/mutant-run.mjs): a control first, the checks unmutated. Self-test:
// key-told-at-once judged by T425-C2 (no key there) must be reported not caught. Run after `npm run build` (npm test
// does): node test/ticket425-mutants.mjs [log dir]. Exits 1 when one is not caught or does not apply, 2 when the
// control fails.
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `cluster-ticket425-mutants-${process.pid}`)
const JS = "dist/src/shem-cluster.js"
const test = "dist/test/ticket425.js"
// (each target run alone, `SHEM_T425_ONLY`: the file's other checks are no part of its verdict)
const tap = (check) => ({ test, check, style: "tap", env: { SHEM_T425_ONLY: `${check} ` } })
const targets = { key: tap("T425-C1"), stop: tap("T425-C2") }
const KEY_AT_ONCE = [["const ended = f === undefined ? Effect.void : reportingUntil(Fiber.await(f), () => [{ name: fnName, handle: callHandle }], \"its key\");", "const ended = Effect.void;"]]
const mutants = [
  { name: "key-told-at-once", target: "key", file: JS, edits: KEY_AT_ONCE, expect: "no second run began beside the first" },
  { name: "attach-unbounded", target: "key", file: JS, edits: [["Effect.map(Effect.timeoutOption(Deferred.await(tableDone), Duration.millis(due - Date.now())), (o) =>", "Effect.map(Effect.asSome(Deferred.await(tableDone)), (o) =>"]], expect: "the next call ended RunUnended" },
  { name: "attach-clock-restarted", target: "key", file: JS, edits: [["const asked = Date.now(), due = Math.max(asked, leftAt + testing.midCallBound);", "const asked = Date.now(), due = asked + testing.midCallBound;"]], expect: "not counted from the next call's Attach" },
  { name: "unreported", target: "stop", file: JS, edits: [["(r) => Effect.logWarning(runUnendedWords(r.name, r.handle, Date.now() - since, held))", "(r) => Effect.sync(() => void r)"]], expect: "was not reported at each mid-call bound" },
  { name: "self-test-wrong-target", target: "stop", file: JS, edits: KEY_AT_ONCE, expect: "no second run began beside the first", selfTest: true }
]
const C1 = "T425-C1 a call one per key whose only caller left keeps its key until its run has ended; a next call ends RunUnended after a bound, and one after the end runs"
const C2 = "T425-C2 the provider closing while a run is in an uninterruptible part waits for its end, reporting it at each bound"
// (each mutant's exact set of failing checks, ticket 171)
const EXACT = {
  "key-told-at-once": [C1],
  "attach-unbounded": [C1],
  "attach-clock-restarted": [C1],
  "unreported": [C2]
}
process.exit(runBatch({ exact: EXACT, title: "cluster ticket425", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
