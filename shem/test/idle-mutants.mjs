// The mutants of letting an idle actor go on memory and SQLite (ticket 33), each judged by test/ticket33-idle.ts (built,
// dist/test/ticket33-idle.js) in its own words:
// - never-let-go: the idle sweep lets no actor go (IDLE1: "the idle actor was not let go").
// - busy-let-go: an actor serving an invocation counts as idle (IDLE2: "let go with an invocation open").
// - memory-not-kept: on memory, nothing is kept of an actor let go, so it starts again (IDLE1: "lost its state").
// On a private copy of the package (test/mutant-run.mjs): a control first, the checks unmutated; a crash, a timeout or
// no verdict is a harness error. Self-test: a mutant of the receipt sweep (records kept past their deadline), which no
// check here meets, must leave IDLE1 passing and be reported not caught.
// Run after `npm run build`: node test/idle-mutants.mjs [log dir]. Exits 1 when one is not caught or does not apply, 2
// when the control fails.
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `idle-mutants-${process.pid}`)
const local = "dist/src/shem/internal/local.js"
const host = "dist/src/shem/internal/host.js"
const test = "dist/test/ticket33-idle.js"
const targets = {
  idle: { test, check: "IDLE1", style: "tap" },
  busy: { test, check: "IDLE2", style: "tap" }
}
const mutants = [
  { name: "never-let-go", target: "idle", file: local, edits: [["    sweepIdle() {\n        if (this.stopped)\n            return;", "    sweepIdle() {\n        if (this.stopped || true)\n            return;"]], expect: "the idle actor was not let go" },
  { name: "busy-let-go", target: "busy", file: host, edits: [["        if (Object.keys(this.incoming).length > 0)\n            return false;\n        return Object.values(this.outgoing)", "        if (Object.keys(this.incoming).length > 0 && false)\n            return false;\n        return true || Object.values(this.outgoing)"]], expect: "let go with an invocation open" },
  { name: "memory-not-kept", target: "idle", file: local, edits: [["                this.suspended.set(k, JSON.stringify(h.snapshot()));", "                void h;"]], expect: "lost its state" },
  { name: "self-test-wrong-target", target: "idle", file: local, edits: [["        this.sweep = { at, timer };", "        this.sweep = { at, timer }; clearTimeout(timer);"]], expect: "lost its state", selfTest: true }
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "busy-let-go": ["IDLE2 an actor serving an invocation stays in memory past its idle time, and leaves once it has ended"],
  "memory-not-kept": ["IDLE1 an actor with no open work leaves memory after its idle time, and its next call finds its state", "IDLE3 an actor let go with a timed trigger pending is woken by it, and the trigger is applied once"],
  "never-let-go": ["IDLE1 an actor with no open work leaves memory after its idle time, and its next call finds its state", "IDLE2 an actor serving an invocation stays in memory past its idle time, and leaves once it has ended", "IDLE3 an actor let go with a timed trigger pending is woken by it, and the trigger is applied once"]
}
process.exit(runBatch({ exact: EXACT, title: "idle", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
