// The mutants of ticket 297's kept-services check (`internal/launch.ts`'s `throughTable` and `keptRun`), judged by
// test/kept-services.ts (built, dist/test/kept-services.js) in its own words:
// - caller-context-restored: a kept run is given its caller's context again, as decision 815's Effect-callers clause
//   had it (`withServices(svc, <the caller's, less its key>)` in place of `keptRun`), so it sees a service only its
//   caller provides (KS1 memory: "its run does not see a service only its caller provides").
// - host-actors-dropped: `keptRun` gives no evidence of its host's actors, so a kept run that calls an actor hosted
//   beside it finds no `Actor.Available` (KS1 memory: "its run calls an actor hosted beside it"; SK5's `pair` hung so).
// On a private copy of the package (test/mutant-run.mjs): a control first, the checks unmutated; a crash, a timeout or
// no verdict is a harness error. Run after `npm run build`: node test/kept-services-mutants.mjs [--check] [log dir].
// Exits 1 when one is not caught or does not apply, 2 when the control fails.
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { callerContextRestored, hostActorsDropped } from "./kept-services-edits.mjs"
import { checkEdits, runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const launch = "dist/src/shem/internal/launch.js"
const test = "dist/test/kept-services.js"
const targets = { KS1: { test, check: "KS1", style: "tap" } }
const mutants = [
  { name: "caller-context-restored", target: "KS1", file: launch, edits: callerContextRestored(["IdempotencyKey", "KeyGiven", "OwnRun"]), expect: "its run does not see a service only its caller provides" },
  { name: "host-actors-dropped", target: "KS1", file: launch, edits: hostActorsDropped(), expect: "its run calls an actor hosted beside it" }
]
const args = process.argv.slice(2)
// (`--check`: each mutant's edits as a run applies them, the core's `checkEdits`, ticket 315)
if (args.includes("--check")) process.exit(checkEdits({ title: "kept-services mutants", root, mutants }))
const given = args.find((a) => !a.startsWith("--"))
const logDir = given ?? join(tmpdir(), `kept-services-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, recorded from a run of this batch on 2026-12-31,
// test/mutant-run.mjs, ticket 171)
const EXACT = { "caller-context-restored": ["KS1 memory", "KS2 SQLite"], "host-actors-dropped": ["KS1 memory", "KS2 SQLite"] }
const code = runBatch({ exact: EXACT, title: "kept-services", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 120_000 })
if (given === undefined && code === 0) rmSync(logDir, { recursive: true, force: true })
else console.log(`# kept-services mutants: logs in ${logDir}`)
process.exit(code)
