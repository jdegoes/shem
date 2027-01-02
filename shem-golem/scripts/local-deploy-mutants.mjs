// The mutants of golem-local's deploy decision (ticket 558; local.mjs's `start`), applied to a private copy of this
// package (the core's test/mutant-run.mjs) and judged by scripts/cli-local.mjs's CLI-GL6, caught only in its own words.
// A golem-local command deploys its build only when the server's current deployment, as Golem reports it, carries
// another version label than the build's revision:
// - always-deploy: every command deploys, the label read and ignored, as before ticket 558 ("an unchanged build the
//   server already runs was deployed again");
// - never-deploy: no command deploys, whatever the server runs ("a build the server does not run (none of it deployed
//   there) was not deployed"; CLI-GL5's deploy to a throwaway server fails too).
// A control runs cli-local unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run: node scripts/local-deploy-mutants.mjs [--check] [log dir]. Prints `ok - ...` or
// `not ok - ...`; exits 1 when a mutant is not caught or does not apply, 2 on a harness error. Without a log dir, its
// logs go in one under TMPDIR, removed when every verdict is right and kept, and named, otherwise.
import { readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const targets = { GL6: { test: "scripts/cli-local.mjs", check: "CLI-GL6", style: "tap" } }
const DECIDED = "if (there.version === revision) note("
const mutants = [
  { name: "always-deploy", target: "GL6", file: "local.mjs", edits: [[DECIDED, "if (false) note("]], expect: "an unchanged build the server already runs was deployed again" },
  { name: "never-deploy", target: "GL6", file: "local.mjs", edits: [[DECIDED, "if (true) note("]], expect: "a build the server does not run (none of it deployed there) was not deployed" }
]
const args = process.argv.slice(2)
const given = args.find((a) => !a.startsWith("--"))
const logDir = given ?? join(tmpdir(), `local-deploy-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a run of this batch prints it: the core's test/mutant-run.mjs, ticket 171)
// (a check's name is its ok line up to its first ": ")
const GL5 = "CLI-GL5 golem-local's start"
const GL6 = "CLI-GL6 golem-local deploys a build only when the server's current deployment, as Golem reports it, has another version label"
const EXACT = { "always-deploy": [GL6], "never-deploy": [GL5, GL6] }
// (a run's bound: test.sh's hang guard, the deadline for a stretch of work with no wait of its own, which cli-local is:
// its stand-ins answer at once)
const guard = Number(/^HANG_GUARD=(\d+)$/m.exec(readFileSync(join(root, "test.sh"), "utf8"))?.[1])
if (!(guard > 0)) { console.log("not ok - local-deploy mutants: HARNESS ERROR, no HANG_GUARD in test.sh"); process.exit(2) }
const code = runBatch({ exact: EXACT, title: "local-deploy", root, logDir, folders: ["local.mjs", "deploy.mjs", "generate.mjs", "update-agents.mjs", "wire-envelope.mjs", "dist", "scripts", "src", "node_modules/shem"], targets, mutants, timeout: guard * 60_000 })
if (given === undefined && code === 0) rmSync(logDir, { recursive: true, force: true })
else console.log(`# local-deploy mutants: logs in ${logDir}`)
process.exit(code)
