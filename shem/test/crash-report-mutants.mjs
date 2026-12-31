// The mutants of ticket 173's one crash report over the wire, each judged by test/crash-report.ts (built,
// dist/test/crash-report.js) in its own words:
// - bare-crash-report: `executeCall` reports a crash of its function's implementation as the Cause's bare text, the
//   function unnamed, as before ticket 173 (CR-1: "in other words than defectReport's (bare)").
// On a private copy of the package (test/mutant-run.mjs): a control first, the check unmutated; a crash, a timeout or
// no verdict is a harness error. Self-test: an element its Schema refuses to encode reported bare, which CR-1's call
// (an Effect, no elements) never meets, must leave CR-1 passing and be reported not caught. The same mutant, on each
// provider's copy of core, is judged by Cluster's and Cloudflare's test/crash-report-mutants.mjs and Golem's
// scripts/crash-report-mutants.mjs.
// Run after `npm run build`: node test/crash-report-mutants.mjs [log dir]. Exits 1 when one is not caught or does not
// apply, 2 when the control fails.
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `crash-report-mutants-${process.pid}`)
const file = "dist/src/shem/internal/execute.js"
const targets = {
  CR1: { test: "dist/test/crash-report.js", check: "CR-1", style: "tap" }
}
const mutants = [
  { name: "bare-crash-report", target: "CR1", file, edits: [["const crashed = (m) => defect(defectReport(wire.name, m));", "const crashed = (m) => defect(m);"]], expect: "in other words than defectReport's (bare)" },
  { name: "self-test-wrong-target", target: "CR1", file, edits: [["defect(defectReport(wire.name, `an element does not encode: ${String(e)}`));", "defect(`an element does not encode: ${String(e)}`);"]], expect: "in other words than defectReport's (bare)", selfTest: true }
]
// (each mutant's exact set of failing checks, as a run of this batch's target printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "bare-crash-report": ["CR-1 memory"]
}
process.exit(runBatch({ exact: EXACT, title: "crash-report", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 120_000 }))
