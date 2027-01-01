// The mutants of ticket 289's warnings (`cli/root.ts`'s `main`, `cli/errors.ts`'s `warningsAsMessages`), each judged
// by test/cli-warnings.ts (built, dist/test/cli-warnings.js) in its own words:
// - warnings-unhandled: `main` installs no listener with --json, so Node prints its warning as no shape describes
//   (WARN1: "every line has its shape");
// - node-printing-kept: the listener is added, Node's own printing not removed, so the warning is said twice, once as
//   no shape (WARN1, in the same words).
// On a private copy of the package (test/mutant-run.mjs): a control first, the checks unmutated; a crash, a timeout or
// no verdict is a harness error. Run after `npm run build`: node test/cli-warnings-mutants.mjs [--check] [log dir].
// Exits 1 when one is not caught or does not apply, 2 when the control fails.
import { rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkEdits, runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const test = "dist/test/cli-warnings.js"
const targets = { WARN1: { test, check: "WARN1", style: "tap" } }
const mutants = [
  { name: "warnings-unhandled", target: "WARN1", file: "dist/src/shem/cli/root.js", edits: [["        warningsAsMessages();", "        void 0;"]], expect: "every line has its shape" },
  { name: "node-printing-kept", target: "WARN1", file: "dist/src/shem/cli/errors.js", edits: [["    process.removeAllListeners(\"warning\");", "    void 0;"]], expect: "every line has its shape" }
]
const args = process.argv.slice(2)
// (`--check`: each mutant's edits as a run applies them, the core's `checkEdits`, ticket 315)
if (args.includes("--check")) process.exit(checkEdits({ title: "cli-warnings mutants", root, mutants }))
const given = args.find((a) => !a.startsWith("--"))
const logDir = given ?? join(tmpdir(), `cli-warnings-mutants-${process.pid}`)
// (each mutant's exact set of failing checks: none yet, recorded from the landing's locked run of this batch,
// test/mutant-run.mjs, ticket 171)
const EXACT = { "warnings-unhandled": null, "node-printing-kept": null }
const code = runBatch({ exact: EXACT, title: "cli-warnings", root, logDir, folders: ["dist", "bin", "test"], targets, mutants, timeout: 120_000 })
if (given === undefined && code === 0) rmSync(logDir, { recursive: true, force: true })
else console.log(`# cli-warnings mutants: logs in ${logDir}`)
process.exit(code)
