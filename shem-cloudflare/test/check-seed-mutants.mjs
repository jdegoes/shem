// The mutant of shem check's shared try seed, judged on cloudflare-local by test/cli-local.mjs's CLI-CF10, which runs
// `shem check --providers memory,cloudflare-local -- try ...` without --seed, as users do:
// - check-seed-unshared: check runs a try given no --seed as given (the installed core's dist/src/shem/cli/check.js),
//   so memory and Miniflare each pick their own seed and their reports differ: caught by CLI-CF10 (run alone:
//   SHEM_CLI_LOCAL_ONLY), "check agrees: differ: stdout".
// The core's test/cli-check.ts CHECK12 catches the same edit on memory and SQLite (test/end-status-mutants.mjs).
// It runs on a private copy of this package, the installed core with it (the core's test/mutant-run.mjs): a control
// first (CLI-CF10 unmutated must pass), and the mutant caught only when CLI-CF10 fails in those words; a crash, a
// timeout or no verdict is a harness error.
// Run after `npm run build` (npm test does): node test/check-seed-mutants.mjs [log dir]. Prints `ok - ...` or
// `not ok - ...`; exits 1 when the mutant is not caught or does not apply, 2 when the control fails. Without a log dir,
// its logs go in one under TMPDIR, removed when every verdict is right (test/run.mjs fails a file that leaves files
// there) and kept, and named, otherwise.
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const given = process.argv[2]
const logDir = given ?? join(tmpdir(), `check-seed-mutants-${process.pid}`)
const targets = { CF10: { test: "test/cli-local.mjs", check: "CLI-CF10", style: "tap", env: { SHEM_CLI_LOCAL_ONLY: "CLI-CF10" } } }
const mutants = [
  { name: "check-seed-unshared", target: "CF10", file: "node_modules/shem/dist/src/shem/cli/check.js", edits: [["command[0] !== \"try\" ||", "true ||"]], expect: "check agrees: differ: stdout" }
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "check-seed-unshared": ["CLI-CF10 a stopping turn's defects that are no crash of a call (its handler throws, it calls while stopping, what it ends with does not encode) are said alike on memory and cloudflare-local"]
}
const code = runBatch({ exact: EXACT, title: "check-seed", root, logDir, folders: ["dist", "src", "test", "node_modules/shem"], targets, mutants, timeout: 300_000 })
if (given === undefined && code === 0) rmSync(logDir, { recursive: true, force: true })
else console.log(`# check-seed mutants: logs in ${logDir}`)
process.exit(code)
