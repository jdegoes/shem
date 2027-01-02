// The mutant of a turn's timers in a store that cannot list its ids, caught by ADV110-1 (ticket 631: judged by the
// store's writes, its provider going once they hold both timers, not 30 ms after the trigger):
// - turn-timers-dropped: pass 110's bug, a write of the one timers entry holding the armed timers and the new one but
//   not the turn's earlier ones (dist/src/shem/internal/local.js): "the store kept 1 of the turn's 2 timers".
// On a private copy of the package (test/mutant-run.mjs): a control first, unmutated; a crash, a timeout or no verdict
// is a harness error.
// Run after `npm run build` (npm test does): node test/adversarial110-mutants.mjs [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `adversarial110-mutants-${process.pid}`)
const test = "dist/test/adversarial110.js"
const targets = { timers: { test, check: "ADV110-1", style: "tap" } }
const mutants = [
  { name: "turn-timers-dropped", target: "timers", file: "dist/src/shem/internal/local.js", edits: [["...(held ? held.timers : [t])]", "t]"]], expect: "the store kept 1 of the turn's 2 timers" }
]
// (each mutant's exact set of failing checks: test/mutant-run.mjs, ticket 171)
const EXACT = { "turn-timers-dropped": ["ADV110-1 a turn's two timers are both stored and both fire after a restart"] }
process.exit(runBatch({ exact: EXACT, title: "adversarial110", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 120_000 }))
