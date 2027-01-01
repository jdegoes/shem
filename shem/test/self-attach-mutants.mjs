// The mutants of ticket 283's self-attach check (`internal/launch.ts`, `throughTable` and `selfAttached`;
// `internal/execute.ts`, the run's `OwnRun`), each judged by test/self-attach.ts (built, dist/test/self-attach.js) in
// its own words:
// - self-attach-unchecked: a call one per key never compares itself with the run it is made in, so a run's call with
//   its own key attaches to itself and waits (SA1: "the run's own call with its key ends CallCycle");
// - own-run-unset: no run is marked as the run one per key it is, so nothing is ever found to be its own call (SA1, in
//   the same words);
// - callee-sees-callers-run: the run its caller's run is in is passed on to a run that run calls (its caller's context
//   given back to a kept run, the caller's run in it: re-aimed by ticket 297), so that callee's own call with its own
//   key is compared with its caller's run, not its own, and waits (SA1: "ends CallCycle under its own run");
// - remote-around-table: a provider's call by name (`callJson`, what `ShemProvider.remote` reaches on every provider)
//   runs the implementation itself, around its table, so a run's call of itself through `remote` runs again instead
//   of ending CallCycle (SA3: "a run's call of itself through remote with its key ends CallCycle"; decision 391, ticket
//   118 F4: Cluster's and Cloudflare's checks judge the same edit in their copies of core).
// On a private copy of the package (test/mutant-run.mjs): a control first, the checks unmutated; a crash, a timeout or
// no verdict is a harness error. Self-test: live-ignored (a run's mark kept after it ends) judged by SA1, whose calls
// are all made while their runs run, must leave SA1 passing and be reported not caught.
// Run after `npm run build`: node test/self-attach-mutants.mjs [--check] [log dir]. Exits 1 when one is not caught or
// does not apply, 2 when the control fails.
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { callerContextRestored } from "./kept-services-edits.mjs"
import { checkEdits, runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const launch = "dist/src/shem/internal/launch.js"
const execute = "dist/src/shem/internal/execute.js"
const test = "dist/test/self-attach.js"
const targets = { SA1: { test, check: "SA1", style: "tap" }, SA3: { test, check: "SA3", style: "tap" } }
const mutants = [
  { name: "self-attach-unchecked", target: "SA1", file: launch, edits: [[": own !== undefined && own.live.on && own.name === svc.definition.name && own.key === key ? selfAttached(svc, own)", ": false ? selfAttached(svc, own)"]], expect: "the run's own call with its key ends CallCycle" },
  { name: "own-run-unset", target: "SA1", file: execute, edits: [["const own = wire.scope === \"\" ? {", "const own = false ? {"]], expect: "the run's own call with its key ends CallCycle" },
  // (re-aimed, ticket 297: a kept run no longer has its caller's context, so the caller's run reaches a callee only if
  // that context is given back, its run in it: kept-services-edits.mjs)
  { name: "callee-sees-callers-run", target: "SA1", file: launch, edits: callerContextRestored(["IdempotencyKey", "KeyGiven"]), expect: "ends CallCycle under its own run" },
  { name: "remote-around-table", target: "SA3", file: execute, edits: [["const c = f.call(decode(sc.argument, argument));", "const c = (f.run ?? f.call)(decode(sc.argument, argument));"]], expect: "a run's call of itself through remote with its key ends CallCycle" },
  { name: "self-test-live-ignored", target: "SA1", file: execute, edits: [["own.live.on = false; };", "void 0; };"]], expect: "ends CallCycle", selfTest: true }
]
const args = process.argv.slice(2)
// (`--check`: each mutant's edits as a run applies them, the core's `checkEdits`, ticket 315)
if (args.includes("--check")) process.exit(checkEdits({ title: "self-attach mutants", root, mutants }))
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `self-attach-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, SA3 and SA4 included (the coordinator, 2026-12-28), as a run of this
// batch printed it, ticket 297's landing, 2026-12-31: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "self-attach-unchecked": ["SA1 memory", "SA2 SQLite", "SA3 memory", "SA4 SQLite"],
  "own-run-unset": ["SA1 memory", "SA2 SQLite", "SA3 memory", "SA4 SQLite"],
  "callee-sees-callers-run": ["SA1 memory", "SA2 SQLite"],
  "remote-around-table": ["SA3 memory", "SA4 SQLite"]
}
process.exit(runBatch({ exact: EXACT, title: "self-attach", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
