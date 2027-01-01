// The mutants of the store laws ticket 113 found unchecked (its law list), applied to a private copy of the built
// provider (dist/src/shem-cluster.js; ../../shem/test/mutant-run.mjs), each caught only when its check fails in its own
// words:
// - `connection-per-open`: every open of a file makes a connection of its own, as before decision 426 (SQ7: "connections
//   opened on the file in one process");
// - `not-single`: a lock operation asked while one of its kind is in flight starts another (decision 436's "at most one
//   refresh and one heartbeat in flight", `single`; LO23: "refresh transactions for");
// - `lease-unchecked`: a fenced save no longer checks its shard's own lease, only its generation (decision 430: a
//   lapsed shard's writes are refused; LO24: "past the lease less the margin").
// - `handover-stalls`: each time a holder lets the connection go, the thread stops 500 ms before the next is given it,
//   as a synchronous wait stopped it (ticket 457: SQ4 judged by its storage's progress, its probe finding the file
//   idle meanwhile; SQ4: "stalled: ", and SQ2's event loop stopped).
// The laws of a runner's life on one node (ticket 123, `test/runner-life.ts`):
// - `time-rule-only`: no runner is judged by process, every one by time (RL1: "took the shard of B, alive in this
//   process");
// - `registry-ignored`: a runner of this process is alive whether its lease keeping lives or not (RL1: "once B's scope
//   closed");
// - `dead-ignored`: a process gone (`ESRCH`) is not judged dead (RL2: "of a dead process's runner");
// - `start-time-always`: a live holder's start time is read with its lock fresh too, a spawn on the hot path (RL2: "a
//   spawn on the hot path");
// - `present-by-time`: a runner is present by its heartbeat's time alone (RL5: "the runners present");
// - `timed-never-kept`: a runner drops the time rule though a registered runner has no identity (RL4: "dropped the
//   time rule").
// The connection's fairness (ticket 179, `connectionLock`; LO25: "reads of one runner's read loop"):
// - `ahead-overtakes-unbounded`: a read of a runner's read loop goes ahead of every waiter not ahead each time it asks,
//   as before ticket 179, so a write waits for ever behind a loop and urgent work taking turns;
// - `ahead-overtakes-by-count`: a waiter is overtaken by at most two reads, of any runners, a count where the law keeps a
//   set: one runner's loop overtakes it twice while another's is idle.
// A control runs each target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/store-law-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = "dist/src/shem-cluster.js"
const targets = {
  SQ7: { test: "dist/test/sqlite-one-writer.js", check: "SQ7", style: "tap" },
  SQ4: { test: "dist/test/sqlite-one-writer.js", check: "SQ4", style: "tap" },
  LO23: { test: "dist/test/lock-ops.js", check: "LO23", style: "tap", env: { SHEM_LOCK_OPS_ONLY: "LO23" } },
  LO24: { test: "dist/test/lock-ops.js", check: "LO24", style: "tap", env: { SHEM_LOCK_OPS_ONLY: "LO24" } },
  LO25: { test: "dist/test/lock-ops.js", check: "LO25", style: "tap", env: { SHEM_LOCK_OPS_ONLY: "LO25" } },
  RL1: { test: "dist/test/runner-life.js", check: "RL1", style: "tap", env: { SHEM_RUNNER_LIFE_ONLY: "RL1" } },
  RL2: { test: "dist/test/runner-life.js", check: "RL2", style: "tap", env: { SHEM_RUNNER_LIFE_ONLY: "RL2" } },
  RL4: { test: "dist/test/runner-life.js", check: "RL4", style: "tap", env: { SHEM_RUNNER_LIFE_ONLY: "RL4" } },
  RL5: { test: "dist/test/runner-life.js", check: "RL5", style: "tap", env: { SHEM_RUNNER_LIFE_ONLY: "RL5" } }
}
const mutants = [
  { name: "connection-per-open", target: "SQ7", file: SRC, edits: [["const f = openFiles.get(key);", "const f = undefined;"], ["const soon = opening.get(key);", "const soon = undefined;"]], expect: "connections opened on the file in one process" },
  { name: "not-single", target: "LO23", file: SRC, edits: [["if (mark !== undefined && current !== undefined)", "if (false)"]], expect: "refresh transactions for" },
  { name: "lease-unchecked", target: "LO24", file: SRC, edits: [["if (!stillHeld(runner, shard) || putFenced.run(id, snap, now, now, shard, token).changes === 0)", "if (putFenced.run(id, snap, now, now, shard, token).changes === 0)"]], expect: "past the lease less the margin" }
,
  { name: "handover-stalls", target: "SQ4", file: SRC, edits: [["            held = undefined;\n            next();\n            // (nothing more queued", "            held = undefined;\n            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500); next();\n            // (nothing more queued"]], expect: "stalled: " },
  { name: "time-rule-only", target: "RL1", file: SRC, edits: [["if (self === undefined || row === undefined || row.ns !== self.ns)", "if (true)"]], expect: "took the shard of B, alive in this process" },
  { name: "registry-ignored", target: "RL1", file: SRC, edits: [['runnerLeases.get(address)?.life === true ? "alive" : "dead"', '"alive"']], expect: "once B's scope closed" },
  { name: "dead-ignored", target: "RL2", file: SRC, edits: [['if (e.code === "ESRCH")', "if (false)"]], expect: "of a dead process's runner" },
  { name: "start-time-always", target: "RL2", file: SRC, edits: [["if (!expired)", "if (false)"]], expect: "a spawn on the hot path" },
  { name: "present-by-time", target: "RL5", file: SRC, edits: [['if (l === "dead" || (l !== "alive" && Number(r.age) >= seconds))', "if (Number(r.age) >= seconds)"]], expect: "the runners present" },
  { name: "timed-never-kept", target: "RL4", file: SRC, edits: [["Number(rows[0]?.n ?? 1) > 0", "false"]], expect: "dropped the time rule" },
  { name: "ahead-overtakes-unbounded", target: "LO25", file: SRC, edits: [["if (queue[j].ahead || (by !== undefined && by !== read))", "if (queue[j].ahead)"]], expect: "reads of one runner's read loop" },
  { name: "ahead-overtakes-by-count", target: "LO25", file: SRC, edits: [["if (queue[j].ahead || (by !== undefined && by !== read))", "if (queue[j].ahead || queue[j].overtaken.size >= 2)"], ["queue[j].overtaken.set(runner, read);", "queue[j].overtaken.set({}, read);"]], expect: "reads of one runner's read loop" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args[0] ?? join(tmpdir(), `store-law-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "connection-per-open": ["SQ7 two runners' SQL clients and Stores and the message storage's collector on one file open one connection to it in this process"],
  "handover-stalls": ["SQ2 two runners in one process on one file", "SQ4 two runners in one process, each in a tight loop of transactions (yielding mid-way) and Store writes, at once"],
  "lease-unchecked": ["LO24 a fenced write is judged against its own shard's lapse"],
  "not-single": ["LO23 a runner's lease keeping has at most one refresh, one heartbeat and one acquire in flight"],
  "time-rule-only": ["RL1 two runners in one process"],
  "registry-ignored": ["RL1 two runners in one process"],
  "dead-ignored": ["RL2 a runner in another process is alive while its process lives, read with no start time on the hot path, and its shard is taken once the process dies"],
  "start-time-always": ["RL2 a runner in another process is alive while its process lives, read with no start time on the hot path, and its shard is taken once the process dies"],
  "present-by-time": ["RL5 the runners present"],
  "timed-never-kept": ["RL4 while a registered runner cannot be judged by process, every runner keeps the time rule for itself, and drops it once that runner is gone"],
  "ahead-overtakes-unbounded": ["LO25 a write waiting for the connection is overtaken by at most one read of each runner's read loop, then by none, while urgent work and the loop take turns holding it"],
  "ahead-overtakes-by-count": ["LO25 a write waiting for the connection is overtaken by at most one read of each runner's read loop, then by none, while urgent work and the loop take turns holding it"]
}
process.exit(runBatch({ exact: EXACT, title: "store laws", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
