// The mutant of stream-bounds' test Worker's dedupe of a keyed refusal (ticket 540), applied to a private copy of this
// package (the core's test/mutant-run.mjs) and judged by test/stream-bounds.mjs's SB-CF8, caught only in its own words.
// `test/send.mjs` sends again an idempotent request whose kept-open connection workerd closed unread: stream-bounds'
// refusals (`/refuse`) are writes, made idempotent by their own keys, which the Worker answers once. SB-CF8 is right
// only if that dedupe is what keeps a second delivery harmless:
// - refuse-dedupe-dropped: the Worker sets a refusal on every delivery, its key ignored, so the second delivery sets
//   it again ("set it again").
// A control runs stream-bounds unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only
// that each edit applies once. Run: node test/stream-bounds-mutants.mjs [--check] [log dir]. Prints `ok - ...` or
// `not ok - ...`; exits 1 when a mutant is not caught or does not apply, 2 on a harness error. Without a log dir, its
// logs go in one under TMPDIR, removed when every verdict is right and kept, and named, otherwise.
import { readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const TEST = "test/stream-bounds.mjs"
const targets = { SB8: { test: TEST, check: "SB-CF8", style: "tap" } }
const DEDUPE = ['if (key !== null && refuseKeys.has(key)) return new Response("refused"); ', ""]
const mutants = [
  { name: "refuse-dedupe-dropped", target: "SB8", file: TEST, edits: [DEDUPE], expect: "a second delivery of the refusal's key set it again" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch's, by the core's one check, ticket 315)
const given = args.find((a) => !a.startsWith("--"))
const logDir = given ?? join(tmpdir(), `stream-bounds-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a run of this batch prints it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "refuse-dedupe-dropped": ["SB-CF8 a refusal delivered twice with one idempotency key, as send sends again a request whose connection workerd closed unread, is set once"]
}
// (a run's bound: stream-bounds.mjs's own deadline in test/manifest.json)
const deadline = JSON.parse(readFileSync(join(root, "test", "manifest.json"), "utf8")).test["stream-bounds.mjs"].deadline
const code = runBatch({ exact: EXACT, title: "stream-bounds", root, logDir, folders: ["src", "test", "node_modules/shem"], targets, mutants, timeout: deadline * 1000 })
if (given === undefined && code === 0) rmSync(logDir, { recursive: true, force: true })
else console.log(`# stream-bounds mutants: logs in ${logDir}`)
process.exit(code)
