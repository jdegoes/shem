// Checks scripts/turn-running.mjs, the judgement rerun-turn-cut-once cuts a turn on (ticket 495), on oplogs shaped as
// Golem 1.6.5 writes them, with no server:
// - init-running: the 495 shape, a fresh agent `Running` while Golem initializes it (its initialization started,
//   not finished, no turn yet), is not its turn running. The old judgement, the status alone, took it for the turn.
// - init-done: its initialization finished, no turn started yet, is not.
// - turn-started: a `deliver` started, not finished, on a `Running` agent, is.
// - turn-finished: one finished since is not.
// - not-running: a `deliver` started on an agent not `Running` (suspended, interrupted) is not.
// - second-turn: an earlier turn finished and a later one started, not finished, is.
// - wired: rerun-turn.mjs judges its cut by turnRunning.
// Mutants (--mutants), each must fail a case: status-only (the judgement before ticket 495), any-method (any started
// invocation taken for the turn), finished-ignored (a finished turn still taken for running).
//   node scripts/turn-running-check.mjs [--mutants]
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"
import { tmpdir } from "node:os"

const here = dirname(fileURLToPath(import.meta.url))
const SRC = readFileSync(join(here, "turn-running.mjs"), "utf8")
const RERUN = readFileSync(join(here, "rerun-turn.mjs"), "utf8")
const at = (i, type, extra = {}) => ({ oplogIndex: i, entry: { type, timestamp: new Date(1_000 + i).toISOString(), ...extra } })
// (an initialization's invocation carries no method of the actor's: Golem's agent initialization, modelled)
const initRunning = [at(1, "Create"), at(2, "AgentInvocationStarted", { invocation: { type: "AgentInitialization" } })]
const init = [...initRunning, at(3, "AgentInvocationFinished")]
const deliverStarted = (i) => at(i, "AgentInvocationStarted", { invocation: { methodName: "deliver" } })
const CASES = [
  { name: "init-running", status: "Running", entries: initRunning, want: false },
  { name: "init-done", status: "Running", entries: init, want: false },
  { name: "turn-started", status: "Running", entries: [...init, deliverStarted(4), at(5, "Start")], want: true },
  { name: "turn-finished", status: "Running", entries: [...init, deliverStarted(4), at(5, "AgentInvocationFinished", { methodName: "deliver" })], want: false },
  { name: "not-running", status: "Suspended", entries: [...init, deliverStarted(4)], want: false },
  { name: "second-turn", status: "Running", entries: [...init, deliverStarted(4), at(5, "AgentInvocationFinished", { methodName: "deliver" }), deliverStarted(6)], want: true },
]
const MUTANTS = {
  "status-only": ["  if (status !== \"Running\") return false\n", "  if (status === \"Running\") return true\n"],
  "any-method": ["e.entry.type === \"AgentInvocationStarted\" && methodOf(e) === \"deliver\"", "e.entry.type === \"AgentInvocationStarted\""],
  "finished-ignored": ["return !entries.some(", "return true || !entries.some("],
}
const dir = mkdtempSync(join(tmpdir(), "turn-running-check-"))
let n = 0
/** The failures of the cases on `src`, a text of turn-running.mjs (written beside a copy of oplog-items.mjs). */
const check = async (src) => {
  const file = join(dir, `turn-running-${n++}.mjs`)
  writeFileSync(file, src.replace("./oplog-items.mjs", pathToFileURL(join(here, "oplog-items.mjs")).href))
  const { turnRunning } = await import(pathToFileURL(file).href)
  return CASES.filter((c) => turnRunning(c.status, c.entries) !== c.want).map((c) => `${c.name}: judged ${!c.want}, wanted ${c.want}`)
}
let bad = 0
const failures = await check(SRC)
if (!/import \{ turnRunning \} from "\.\/turn-running\.mjs"/.test(RERUN) || !/turnRunning\(status, /.test(RERUN)) failures.push("wired: rerun-turn.mjs does not judge its cut by turnRunning")
if (failures.length === 0) console.log(`ok - turn-running-check: ${CASES.map((c) => c.name).join(", ")}, wired`)
else { bad++; for (const f of failures) console.log(`not ok - turn-running-check: ${f}`) }
if (process.argv.includes("--mutants")) {
  for (const [name, [from, to]] of Object.entries(MUTANTS)) {
    if (!SRC.includes(from)) { bad++; console.log(`not ok - turn-running-check mutant ${name}: its text is not in scripts/turn-running.mjs`); continue }
    const f = await check(SRC.replace(from, to))
    if (f.length === 0) { bad++; console.log(`not ok - turn-running-check mutant ${name}: not caught`) }
    else console.log(`ok - turn-running-check mutant ${name}: caught (${f.join(" | ")})`)
  }
}
rmSync(dir, { recursive: true, force: true })
process.exit(bad === 0 ? 0 : 1)
