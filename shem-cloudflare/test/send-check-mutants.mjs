// The mutants of ticket 624's check (test/send-check.mjs SC-6), applied to a private copy of the package's tests (the
// core's runBatch), each caught only in its own words:
// - `peek-as-post`: a look at what an object has stored goes as a POST again, as before the ticket, so one written on
//   a kept-open connection that workerd closes unread is not sent again (SC-6: "the look written while workerd was
//   stopped").
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. node test/send-check-mutants.mjs [--check] [log dir].
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const SC6 = "SC-6 a look at what an object has stored, written on a kept-open connection that workerd, stopped past its idle close, closes unread, is sent again and answered"
const targets = { sc: { test: "test/send-check.mjs", check: "SC-6", style: "tap" } }
const mutants = [
  { name: "peek-as-post", target: "sc", file: "test/store-peek.mjs",
    edits: [["?look=${encodeURIComponent(JSON.stringify({ after: heard, find }))}`)", "?look=${encodeURIComponent(JSON.stringify({ after: heard, find }))}`, { method: \"POST\" })"]],
    expect: "the look written while workerd was stopped" }
]
const args = process.argv.slice(2)
const given = args.find((a) => !a.startsWith("--"))
const logDir = given ?? join(tmpdir(), `cloudflare-send-check-mutants-${process.pid}`)
const EXACT = { "peek-as-post": [SC6] }
const code = runBatch({ exact: EXACT, title: "cloudflare send-check", root, logDir, folders: ["test", "src"], targets, mutants, timeout: 300_000 })
// (its logs deleted when the batch passes and no log dir was given, as restart-outbox's are; kept, and said where,
// otherwise)
if (given === undefined && code === 0) rmSync(logDir, { recursive: true, force: true })
else console.log(`# cloudflare send-check mutants: logs in ${logDir}`)
process.exit(code)
