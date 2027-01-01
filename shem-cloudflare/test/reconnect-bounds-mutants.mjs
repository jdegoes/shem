// The mutants of RB-CF1's order (ticket 293), applied to test/reconnect-bounds.mjs itself in a private copy of this
// package (the core's test/mutant-run.mjs) and judged by RB-CF1 run alone (SHEM_RB_ONLY), each caught only in its own
// words. RB-CF1 is right only if its call is evicted while it runs and every reconnect is refused past the minute:
// - refusal-dropped: the check never refuses the reconnects, so the caller reconnects at once after the eviction
//   ("not past the minute").
// - ended-before-eviction: the check opens the call's gate and waits for the run to end before it evicts, the order
//   the probe of 2026-12-28 found load could produce (the eviction posted 4 to 7 ms after the run started): the caller
//   hears the call's end with no reconnect ("not past the minute").
// And one of the provider (ticket 507), judged by RB-CF3 run alone (its edited file runs in workerd, so marked by the
// line it logs, `markByLog`), the one check that reaches a function call's fence:
// - fn-call-unfenced: a function call kept here whose caller's lease lapsed is not fenced (an actor's invocation still
//   is): RB-CF3's call run again goes on to its end ("not fenced once its caller's lease lapsed").
// A control runs RB-CF1 unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run: node test/reconnect-bounds-mutants.mjs [--check] [log dir]. Prints `ok - ...` or
// `not ok - ...`; exits 1 when a mutant is not caught or does not apply, 2 on a harness error. Without a log dir, its
// logs go in one under TMPDIR, removed when every verdict is right and kept, and named, otherwise.
import { readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const TEST = "test/reconnect-bounds.mjs"
const HOST = "src/shem-cloudflare.ts"
const targets = { CF1: { test: TEST, check: "RB-CF1", style: "tap", env: { SHEM_RB_ONLY: "RB-CF1 " } }, CF3: { test: TEST, check: "RB-CF3", style: "tap", env: { SHEM_RB_ONLY: "RB-CF3 " }, markByLog: true } }
const mutants = [
  { name: "refusal-dropped", target: "CF1", file: TEST,
    edits: [["  assert.equal((await post(`/refuse/${id}/${refuse}`)).text, \"refused\")\n", ""]],
    expect: "not past the minute" },
  { name: "ended-before-eviction", target: "CF1", file: TEST,
    edits: [["  while ((await runs(id)).length === 0) await sleep(25)\n",
      "  while ((await runs(id)).length === 0) await sleep(25)\n  if (millis === 0) { await post(`/open/${id}`); while (!(await runs(id)).some((r) => r.done)) await sleep(25) }\n"]],
    expect: "not past the minute" },
  { name: "fn-call-unfenced", target: "CF3", file: HOST, edits: [["          await this.fence(h, fn)\n          continue\n        }\n        next = Math.min(next, ref + CALLER_LEASE)", "          if (!fn) await this.fence(h, fn)\n          continue\n        }\n        next = Math.min(next, ref + CALLER_LEASE)"]],
    expect: "the call was not fenced once its caller's lease lapsed" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch's, by the core's one check, ticket 315)
const given = args.find((a) => !a.startsWith("--"))
const logDir = given ?? join(tmpdir(), `reconnect-bounds-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch prints it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "refusal-dropped": ["RB-CF1 a caller reconnecting more than a minute after its call ended hears the call's real end, kept in storage"],
  "ended-before-eviction": ["RB-CF1 a caller reconnecting more than a minute after its call ended hears the call's real end, kept in storage"],
  "fn-call-unfenced": ["RB-CF3 a caller that cannot reach its object for its mid-call bound, set on host to 100 s, hears Unavailable, Unconfirmed, ran, and waits no longer; its lease then lapses, and the call is fenced"]
}
// (a run's bound: reconnect-bounds.mjs's own deadline in test/manifest.json, its longest silence, which RB-CF1 alone
// is within)
const deadline = JSON.parse(readFileSync(join(root, "test", "manifest.json"), "utf8")).test["reconnect-bounds.mjs"].deadline
const code = runBatch({ exact: EXACT, title: "reconnect-bounds", root, logDir, folders: ["src", "test", "node_modules/shem"], targets, mutants, timeout: deadline * 1000 })
if (given === undefined && code === 0) rmSync(logDir, { recursive: true, force: true })
else console.log(`# reconnect-bounds mutants: logs in ${logDir}`)
process.exit(code)
