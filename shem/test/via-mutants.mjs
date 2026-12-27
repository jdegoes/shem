// The via law's mutant (decision 596): a passed-on `Unavailable` keeps `via: "callee"` whatever its reason.
// - via-dropped: `passedOn` (dist/src/shem/internal/unavailable.js) keeps no `via`: caught by the unhappy property's
//   via law (test/properties/unhappy.ts, `SHEM_UNHAPPY_ONLY=via`) in its own words, "passed on without via".
// On a private copy of the package (test/mutant-run.mjs): a control first, the law unmutated; a crash, a timeout or no
// verdict is a harness error. Self-test: `isExhausted` answering false (a 503 not chosen for an exhausted end), judged
// by the via law, which it leaves kept, must be reported not caught.
// Run after `npm run build`: node test/via-mutants.mjs [log dir]. Exits 1 when one is not caught or does not apply, 2
// when the control fails.
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `via-mutants-${process.pid}`)
const file = "dist/src/shem/internal/unavailable.js"
const targets = { via: { test: "dist/test/properties/unhappy.js", check: "unhappy via law:", style: "tap", env: { SHEM_UNHAPPY_ONLY: "via" } } }
const mutants = [
  { name: "via-dropped", target: "via", file, edits: [['reason: u.reason, ran: true, via: "callee" });', "reason: u.reason, ran: true });"]], expect: "passed on without via" },
  { name: "self-test-wrong-target", target: "via", file, edits: [['export const isExhausted = (u) => u?.reason._tag === "Exhausted";', "export const isExhausted = (u) => false;"]], expect: "passed on without via", selfTest: true }
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "via-dropped": ["unhappy via law"]
}
process.exit(runBatch({ exact: EXACT, title: "via", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
