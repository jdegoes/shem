// The mutants of the connection's thread handshake (ticket 113; dist/src/sqlite-thread.js, dist/src/sqlite-worker.js),
// each applied to a private copy of the built package (../../shem/test/mutant-run.mjs) and caught only when ST1 fails
// in its own words, naming the slow moment it forced:
// - `stale-notify`: the asker waits once, not until its flag is raised: woken by the thread's late notify of the answer
//   before, it reads no answer (ST1: "lateNotify:");
// - `reply-not-awaited`: the asker takes no answer still on its way into the port (ST1: "lateReply:");
// - `request-not-awaited`: the thread counts a request still on its way into the port as taken, and sleeps with it
//   asked, a hang (ST1: "lateRequest: no answer within its deadline");
// - `thread-given-eval-options`: the thread is given the process's options as they are, `--input-type` among them,
//   which it refuses before its own code runs (ST5: "a process run with --input-type");
// - `start-not-awaited`: the opener does not wait for the thread's start, and a thread that cannot open its file is
//   not told at the open (ST5: "a file that cannot be opened");
// - `memory-threaded`: a database in memory is opened on a thread of its own, each statement a hop for nothing (ST6:
//   "a database in memory was opened on a thread of its own").
// A control runs each check unmutated first; a crash, a timeout or no verdict is a harness error. Self-test: a commit in flight
// no longer marks the connection busy, which ST3 alone checks: judged by ST1, it must be reported not caught.
// `--check`: only that each edit applies once. Run after `npm run build`: node test/sqlite-thread-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const TEST = "dist/test/sqlite-thread.js"
const THREAD = "dist/src/sqlite-thread.js"
const WORKER = "dist/src/sqlite-worker.js"
const targets = { ST1: { test: TEST, check: "ST1", style: "tap" }, ST5: { test: TEST, check: "ST5", style: "tap" }, ST6: { test: TEST, check: "ST6", style: "tap" } }
const mutants = [
  { name: "stale-notify", target: "ST1", file: THREAD, edits: [["while (Atomics.load(signal, 0) === 0)\n            Atomics.wait(signal, 0, 0);", "if (Atomics.load(signal, 0) === 0)\n            Atomics.wait(signal, 0, 0);"]], expect: "lateNotify:" },
  { name: "reply-not-awaited", target: "ST1", file: THREAD, edits: [["while (got === undefined && Atomics.load(signal, 0) === 1) {", "while (false) {"]], expect: "lateReply:" },
  { name: "request-not-awaited", target: "ST1", file: WORKER, edits: [["if (++n % 64 === 0)\n                pause(0.02);", "handled = Atomics.load(signal, 1);"]], expect: "lateRequest: no answer within its deadline" },
  { name: "thread-given-eval-options", target: "ST5", file: THREAD, edits: [["execArgv: threadArgv()", "execArgv: process.execArgv"]], expect: "a process run with --input-type" },
  { name: "start-not-awaited", target: "ST5", file: THREAD, edits: [["started(signal, ended, worker);", ""]], expect: "a file that cannot be opened" },
  { name: "memory-threaded", target: "ST6", file: THREAD, edits: [["if (options.inline === true)\n        return here(path);", ""]], expect: "a database in memory was opened on a thread of its own" },
  { name: "self-test-not-busy", target: "ST1", file: THREAD, edits: [["get pending() { return waiting.size > 0; }", "get pending() { return false; }"]], expect: "lateNotify:", selfTest: true }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => { const t = readFileSync(join(root, m.file), "utf8"); return m.edits.some(([from]) => t.split(from).length !== 2) }).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - sqlite-thread mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - sqlite-thread mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args[0] ?? join(tmpdir(), `sqlite-thread-mutants-${process.pid}`)
process.exit(runBatch({ title: "sqlite-thread", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
