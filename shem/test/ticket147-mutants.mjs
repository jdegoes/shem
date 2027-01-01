// The mutant of ticket 147, judged by test/ticket147.ts (built, dist/test/ticket147.js) in its own words:
// - port-forgotten: a function call cut by its caller is interrupted and forgotten at once, as before the fix
//   (internal/local.ts, `cutCall`): T147-1 ("the call still running is held by the system"), T147-2 ("part of it")
//   and T147-3 (the edit changing after nothing was held).
// On a private copy of the package (test/mutant-run.mjs): a control first, the checks unmutated. Self-test: a mutant
// that drops a defect's log line (no check here reads it) must leave T147-1 passing and be reported not caught.
// Run after `npm run build`: node test/ticket147-mutants.mjs [log dir]. Exits 1 when one is not caught or does not
// apply, 2 when the control fails.
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `ticket147-mutants-${process.pid}`)
const local = "dist/src/shem/internal/local.js"
const test = "dist/test/ticket147.js"
const targets = { held: { test, check: "T147-1", style: "tap" } }
const mutants = [
  { name: "port-forgotten", target: "held", file: local, edits: [["        port.interrupt(() => { report(); if (this.functionPorts.get(handle) === port)\n            this.functionPorts.delete(handle); ended?.(); });", "        port.interrupt();\n        report();\n        this.functionPorts.delete(handle);\n        ended?.();"]], expect: "the call still running is held by the system" },
  { name: "self-test-wrong-target", target: "held", file: local, edits: [["            this.defect(`no implementation for function ${wire.name}`);", "            void wire;"]], expect: "never", selfTest: true }
]
// (each mutant's exact set of failing checks, as a run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "port-forgotten": ["T147-1 an actor's function call cut by an interruption is held until its uninterruptible run has ended, then let go", "T147-2 an upload through the Workspace actor on WorkspaceLocal, interrupted after its first file", "T147-3 an edit through the Workspace actor on WorkspaceLocal, interrupted while its write is held"]
}
process.exit(runBatch({ exact: EXACT, title: "ticket147", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
