// The mutants of ticket 283's self-attach check on Effect Cluster, each an edit of the installed core's dist
// (node_modules/shem: `internal/launch.js`'s `throughTable`, `internal/execute.js`'s run's `OwnRun` and its call by
// name), the same edits as core's test/self-attach-mutants.mjs, judged by test/self-attach.ts (built,
// dist/test/self-attach.js) in its own words:
// - self-attach-unchecked: a call one per key never compares itself with the run it is made in (SA-CL1: "the run's own
//   call with its key ends CallCycle");
// - own-run-unset: no run is marked as the run one per key it is, Cluster's entity run through `executeCall` included
//   (SA-CL1, in the same words);
// - callee-sees-callers-run: the run its caller's run is in is passed on to a run that run calls (SA-CL1: "ends
//   CallCycle under its own run");
// - remote-around-table: a provider's call by name (`callJson`, what `ShemProvider.remote` reaches on Cluster too)
//   runs the implementation itself, around its table (SA-CL2: "a run's call of itself through remote with its key ends
//   CallCycle"; decision 391, ticket 118 F4).
// Each runs on a private copy of the package, the installed core with it (code/shem/test/mutant-run.mjs): a control
// first, unmutated, and a mutant caught only when its check fails in its own words (`expect`). `--check`: only that
// each edit applies once. Run after `npm run build` (npm test does): node test/self-attach-mutants.mjs [--check] [log dir].
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { callerContextRestored } from "../../shem/test/kept-services-edits.mjs"
import { checkEdits, runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const LAUNCH = "node_modules/shem/dist/src/shem/internal/launch.js"
const EXECUTE = "node_modules/shem/dist/src/shem/internal/execute.js"
// (each target run alone, `SHEM_SA_ONLY`: the file's other check is no part of its verdict)
const tap = (check) => ({ test: "dist/test/self-attach.js", check, style: "tap", env: { SHEM_SA_ONLY: `${check} ` } })
const targets = { "SA-CL1": tap("SA-CL1"), "SA-CL2": tap("SA-CL2") }
const mutants = [
  { name: "self-attach-unchecked", target: "SA-CL1", file: LAUNCH, edits: [[": own !== undefined && own.live.on && own.name === svc.definition.name && own.key === key ? selfAttached(svc, own)", ": false ? selfAttached(svc, own)"]], expect: "the run's own call with its key ends CallCycle" },
  { name: "own-run-unset", target: "SA-CL1", file: EXECUTE, edits: [["const own = wire.scope === \"\" ? {", "const own = false ? {"]], expect: "the run's own call with its key ends CallCycle" },
  // (re-aimed, ticket 297: the caller's context given back to a kept run, its run in it, core's kept-services-edits.mjs)
  { name: "callee-sees-callers-run", target: "SA-CL1", file: LAUNCH, edits: callerContextRestored(["IdempotencyKey", "KeyGiven"]), expect: "ends CallCycle under its own run" },
  { name: "remote-around-table", target: "SA-CL2", file: EXECUTE, edits: [["const c = f.call(decode(sc.argument, argument));", "const c = (f.run ?? f.call)(decode(sc.argument, argument));"]], expect: "a run's call of itself through remote with its key ends CallCycle" }
]
// (each mutant's exact set, ticket 171: as a run of this batch printed it, ticket 297's landing, 2026-12-31)
const exact = {
  "self-attach-unchecked": ["SA-CL1 Cluster"],
  "own-run-unset": ["SA-CL1 Cluster"],
  "callee-sees-callers-run": ["SA-CL1 Cluster"],
  "remote-around-table": ["SA-CL2 Cluster"]
}
const args = process.argv.slice(2)
// (`--check`: each mutant's edits as a run applies them, the core's `checkEdits`, ticket 315)
if (args.includes("--check")) process.exit(checkEdits({ title: "cluster self-attach mutants", root, mutants }))
const given = args.find((a) => !a.startsWith("--"))
const logDir = given ?? join(tmpdir(), `cluster-self-attach-mutants-${process.pid}`)
const code = runBatch({ title: "cluster self-attach", root, logDir, folders: ["dist", "test", "node_modules/shem"], targets, mutants, exact, timeout: 300_000 })
if (given === undefined && code === 0) rmSync(logDir, { recursive: true, force: true })
else console.log(`# cluster self-attach mutants: logs in ${logDir}`)
process.exit(code)
