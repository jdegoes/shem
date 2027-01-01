// The mutants of a restart's outbox recovery (ticket 516), applied to the provider in a private copy of this package
// (the core's test/mutant-run.mjs) and judged by test/restart-outbox.mjs's RO-1 (its edited file runs in workerd, so
// marked by the line it logs, `markByLog`), each caught only in its own words. RO-1 is right only if a call left in a
// job's outbox by a restart is sent by the new runtime, with no other use of the job to send it:
// - watch-unset: the turn that puts the call in the outbox sets no watch alarm, so the cut leaves none pending, and
//   the new runtime, the job left to its alarm, never sends it: nothing moves ("not answered").
// And one judged by RO-3 (ticket 519), the check that reaches the alarm's own re-arm while sends are still to go (ticket
// 8): RO-1's alarm sends the call and ends with the outbox empty, so removing that re-arm leaves RO-1 passing:
// - rearm-removed: an alarm that ends with the call still in the outbox, none held, sets no watch, so a restart after
//   it leaves none pending, and the new runtime never sends it: nothing moves ("not answered").
// A control runs RO-1 unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that each
// edit applies once. Run: node test/restart-outbox-mutants.mjs [--check] [log dir]. Prints `ok - ...` or `not ok -
// ...`; exits 1 when a mutant is not caught or does not apply, 2 on a harness error. Without a log dir, its logs go in
// one under TMPDIR, removed when every verdict is right and kept, and named, otherwise.
import { readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const TEST = "test/restart-outbox.mjs"
const HOST = "src/shem-cloudflare.ts"
const targets = { RO1: { test: TEST, check: "RO-1", style: "tap", markByLog: true }, RO3: { test: TEST, check: "RO-3", style: "tap", markByLog: true } }
const WATCH = ["          if (watch !== undefined) await this.alarmAtMost(watch).catch(() => { this.armAtMost(watch) })\n", ""]
const REARM = ["      if (this.held.size === 0 && (await this.state.storage.list({ prefix: \"out:\", limit: 1 })).size > 0) await this.alarmAtMost(Date.now() + OUTBOX_WATCH)\n", ""]
const mutants = [
  { name: "watch-unset", target: "RO1", file: HOST, edits: [WATCH], expect: "the call cut off by the restart was not answered" },
  { name: "rearm-removed", target: "RO3", file: HOST, edits: [REARM], expect: "the call cut off by the restart was not answered" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch's, by the core's one check, ticket 315)
const given = args.find((a) => !a.startsWith("--"))
const logDir = given ?? join(tmpdir(), `restart-outbox-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch prints it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "watch-unset": ["RO-1 the send held", "RO-3 the send held past its watch"],
  "rearm-removed": ["RO-3 the send held past its watch"]
}
// (a run's bound: restart-outbox.mjs's own deadline in test/manifest.json)
const deadline = JSON.parse(readFileSync(join(root, "test", "manifest.json"), "utf8")).test["restart-outbox.mjs"].deadline
const code = runBatch({ exact: EXACT, title: "restart-outbox", root, logDir, folders: ["src", "test", "node_modules/shem"], targets, mutants, timeout: deadline * 1000 })
if (given === undefined && code === 0) rmSync(logDir, { recursive: true, force: true })
else console.log(`# restart-outbox mutants: logs in ${logDir}`)
process.exit(code)
