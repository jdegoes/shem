// The mutants of ticket 297's kept-services check on Effect Cluster, judged by test/kept-services.ts (built,
// dist/test/kept-services.js) in its own words:
// - caller-context-restored: the installed core's `throughTable` gives a kept run its caller's context again (core's
//   edit, test/kept-services-edits.mjs): the run of a function built over the provider sees a service only its caller
//   provides (KS-CL1: "its run does not see a service only its caller provides");
// - registered-without-host: the function table's `Run` runs a registered function's kept run as registered, with no
//   host services (dist/src/shem-cluster.js, as before ticket 297): its own client is not found (KS-CL1: "a registered
//   function, kept: its run calls its own client");
// - host-actors-dropped: the installed core's `keptRun` gives no evidence of its host's actors (core's edit): a kept
//   run that calls an actor hosted beside it finds no `Actor.Available` (KS-CL1: "its run calls an actor hosted beside it").
// Each runs on a private copy of the package, the installed core with it (code/shem/test/mutant-run.mjs): a control
// first, unmutated, and a mutant caught only when its check fails in its own words (`expect`). `--check`: only that
// each edit applies once. Run after `npm run build` (npm test does): node test/kept-services-mutants.mjs [--check] [log dir].
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { callerContextRestored, hostActorsDropped } from "../../shem/test/kept-services-edits.mjs"
import { checkEdits, runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const JS = "dist/src/shem-cluster.js"
const LAUNCH = "node_modules/shem/dist/src/shem/internal/launch.js"
const targets = { "KS-CL1": { test: "dist/test/kept-services.js", check: "KS-CL1", style: "tap" } }
const mutants = [
  { name: "caller-context-restored", target: "KS-CL1", file: LAUNCH, edits: callerContextRestored(["IdempotencyKey", "KeyGiven", "OwnRun"]), expect: "its run does not see a service only its caller provides" },
  { name: "registered-without-host", target: "KS-CL1", file: JS, edits: [['const f = found !== undefined && type === "" && wire.scope === "" ? keptRun(found, hostFunctions(), hostActors()) : found;', "const f = found;"]], expect: "a registered function, kept: its run calls its own client" },
  { name: "host-actors-dropped", target: "KS-CL1", file: LAUNCH, edits: hostActorsDropped(), expect: "its run calls an actor hosted beside it" }
]
// (each mutant's exact set, ticket 171, recorded from a run of this batch on 2026-12-31)
const exact = { "caller-context-restored": ["KS-CL1 Cluster"], "registered-without-host": ["KS-CL1 Cluster"], "host-actors-dropped": ["KS-CL1 Cluster"] }
const args = process.argv.slice(2)
// (`--check`: each mutant's edits as a run applies them, the core's `checkEdits`, ticket 315)
if (args.includes("--check")) process.exit(checkEdits({ title: "cluster kept-services mutants", root, mutants }))
const given = args.find((a) => !a.startsWith("--"))
const logDir = given ?? join(tmpdir(), `cluster-kept-services-mutants-${process.pid}`)
const code = runBatch({ title: "cluster kept-services", root, logDir, folders: ["dist", "test", "node_modules/shem"], targets, mutants, exact, timeout: 300_000 })
if (given === undefined && code === 0) rmSync(logDir, { recursive: true, force: true })
else console.log(`# cluster kept-services mutants: logs in ${logDir}`)
process.exit(code)
