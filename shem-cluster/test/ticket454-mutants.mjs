// The mutants of ticket 454 on Effect Cluster, each applied to the built test (dist/test/deploys.js) and judged by
// deploys.ts's C5 in its own words:
// - wait-removed: the deploy comes as soon as the holder's call is submitted, with no wait for its request of `hold`
//   to begin on "h" (the latch and the call after it removed, as the 300 ms sleep did under load): C5 hears that
//   request end "not run".
// On a private copy of the package (code/shem/test/mutant-run.mjs): a control first, the check unmutated. Self-test:
// wait-removed judged by C1 (no holder there) must be reported not caught. Run after `npm run build` (npm test
// does): node test/ticket454-mutants.mjs [log dir]. Exits 1 when one is not caught or does not apply, 2 when the
// control fails.
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `cluster-ticket454-mutants-${process.pid}`)
const test = "dist/test/deploys.js"
// (each target check run alone, `DPL_ONLY`: the file's other checks are no part of its verdict)
const tap = (check) => ({ test, check, style: "tap", env: { DPL_ONLY: `${check} ` } })
const targets = { c5: tap("C5"), c1: tap("C1") }
const WAIT = "yield* Effect.timeoutOrElse(holdBegunAfter(begun), { duration: \"30 seconds\", orElse: () => Effect.die(new Error(\"the holder's request of hold had not begun on \\\"h\\\" in 30 s\")) });"
const CALL_AFTER = "yield* Actor.client(Counter)({ id: \"h\" }).get();"
const WAIT_REMOVED = [[WAIT, ""], [CALL_AFTER, ""]]
const mutants = [
  { name: "wait-removed", target: "c5", file: test, edits: WAIT_REMOVED, expect: "an actor's open request of it" },
  { name: "self-test-wrong-target", target: "c1", file: test, edits: WAIT_REMOVED, expect: "an actor's open request of it", selfTest: true }
]
const C5 = "C5 a method removed"
// (each mutant's exact set of failing checks, ticket 171)
const EXACT = { "wait-removed": [C5] }
process.exit(runBatch({ exact: EXACT, title: "cluster ticket454", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
