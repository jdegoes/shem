// The mutant of ticket 509's hop-by-hop rule (`internal/hop-by-hop.ts`), judged by test/hop-by-hop.ts (built,
// dist/test/hop-by-hop.js) in its own words:
// - hops-passed-on: no header is a hop's, so `listening` writes a handler's response's `connection`, `keep-alive` and
//   the rest as they are, and hands a request's on (HB1: "connection=\"keep-alive, x-named\"", the probe's first
//   round told keep-alive; HB2: "the handler was handed").
// On a private copy of the package (test/mutant-run.mjs): a control first, the checks unmutated; a crash, a timeout or
// no verdict is a harness error. Run after `npm run build`: node test/hop-by-hop-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const rule = "dist/src/shem/internal/hop-by-hop.js"
const test = "dist/test/hop-by-hop.js"
const HB1 = "HB1 listening writes no hop-by-hop header of its handler's response: a connection: close request is answered close, and no socket is reused"
const HB2 = "HB2 listening hands its handler none of a request's hop-by-hop headers, and the rest as sent"
const targets = {
  HB1: { test, check: "HB1", style: "tap" },
  HB2: { test, check: "HB2", style: "tap" }
}
const mutants = [
  { name: "hops-passed-on", target: "HB1", file: rule, edits: [["    return HOP.has(n) || n.startsWith(\"proxy-\") || named.has(n);", "    return false;"]], expect: "connection=\"keep-alive, x-named\"" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `hop-by-hop-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "hops-passed-on": ["HB1 listening writes no hop-by-hop header of its handler's response", HB2]
}
process.exit(runBatch({ exact: EXACT, title: "hop-by-hop", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 120_000 }))
