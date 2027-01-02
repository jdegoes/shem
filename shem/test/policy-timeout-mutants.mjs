// Mutants of the policies' timeout and retry, caught by properties/policy's policies check (ticket 632: a case's
// timeout is short only where the model says it ends the call, a slow attempt held until it does, and cannot fire
// elsewhere, so neither outcome is raced against the machine's speed):
// - impl-timeout-ignored: an implementation's timeout never applied (dist/src/shem/Policy.js): its slow attempt, held,
//   never ends, and the case fails by its own 20 s limit.
// - retry-short: Policy.retry stops after two attempts: "error after three" sees two keys.
// On a private copy of the package (test/mutant-run.mjs): a control first, unmutated; a crash, a timeout or no verdict
// is a harness error. The property's seed is fixed (SHEM_PROPERTY_SEED, "shem" by default), so its cases are too.
// Run after `npm run build` (npm test does): node test/policy-timeout-mutants.mjs [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `policy-timeout-mutants-${process.pid}`)
const test = "dist/test/properties/policy.js"
const targets = { policies: { test, check: "policies", style: "tap" } }
const file = "dist/src/shem/Policy.js"
const mutants = [
  { name: "impl-timeout-ignored", target: "policies", file, edits: [["    if (options.timeout !== undefined)\n", "    if (false)\n"]], expect: "the case itself failed: TimeoutError" },
  { name: "retry-short", target: "policies", file, edits: [["return Effect.retry(once, schedule);", "return Effect.retry(once, { schedule, times: 1 });"]], expect: "2 distinct keys reached the callee (2 attempts), not 3" }
]
// (each mutant's exact set of failing checks: test/mutant-run.mjs, ticket 171)
const EXACT = { "impl-timeout-ignored": ["policies"], "retry-short": ["policies"] }
process.exit(runBatch({ exact: EXACT, title: "policy-timeout", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 400_000 }))
