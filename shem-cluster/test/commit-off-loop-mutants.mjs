// The mutants of ticket 443's checks (test/commit-off-loop.ts), applied to the built provider (dist/src/shem-cluster.js)
// in a private copy of the package (../../shem/test/mutant-run.mjs), each caught only in its own words:
// - `commit-on-loop` (twice, one target each): the file's writing connection on the event loop again (`localConn` for
//   a file, as before the worker), so a commit held as on a busy disk stops the loop: a timer fires late (CO-1) and the
//   HTTP port answers late (CO-2); and, a third time, the loop stops for as long as the hold (CO-2, judged against the
//   hold, not a wall: ticket 457).
// - `busy-refused`: a test's own write (`whenFreeForTesting`) refused at its first BUSY, as a plain write is (CO-3).
// - `busy-blocks`: a test's writer connection (`writerForTesting`) waits for the lock in SQLite's busy handler, on the
//   event loop, as the tests' `busy_timeout = 5000` connections did (CO-3: the loop stops; CO-4: it waits inside the transaction).
// - `transaction-retried`: such a write retried inside an open transaction too (CO-4).
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: each edit
// applies once, by the core's shared check. Run after `npm run build`: node test/commit-off-loop-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const PROVIDER = "dist/src/shem-cluster.js"
const targets = { co1: { test: "dist/test/commit-off-loop.js", check: "CO-1", style: "tap" }, co2: { test: "dist/test/commit-off-loop.js", check: "CO-2", style: "tap" }, co3: { test: "dist/test/commit-off-loop.js", check: "CO-3", style: "tap" }, co4: { test: "dist/test/commit-off-loop.js", check: "CO-4", style: "tap" } }
// (the file's connection, `first` since ticket 488 wraps it to be renewed, opened on the loop)
const ON_LOOP = [["const first = memory ? localConn(path, BUSY_TIMEOUT) : await workerConn(path, BUSY_TIMEOUT);\n", "const first = localConn(path, BUSY_TIMEOUT);\n"]]
const mutants = [
  { name: "commit-on-loop", target: "co1", file: PROVIDER, edits: ON_LOOP, expect: "a 200 ms timer fired" },
  { name: "commit-on-loop-http", target: "co2", file: PROVIDER, edits: ON_LOOP, expect: "the HTTP port answered after" },
  { name: "commit-on-loop-gap", target: "co2", file: PROVIDER, edits: ON_LOOP, expect: "as long as the hold" },
  { name: "busy-refused", target: "co3", file: PROVIDER, edits: [["if (!isBusy(e) || db.isTransaction) {", "if (true) {"]], expect: "the write was refused" },
  { name: "busy-blocks", target: "co3", file: PROVIDER, edits: [["    const db = new DatabaseSync(path);\n    db.exec(\"pragma busy_timeout = 0\");\n    return db;", "    const db = new DatabaseSync(path);\n    db.exec(\"pragma busy_timeout = 60000\");\n    return db;"]], expect: "the event loop stopped for" },
  { name: "transaction-retried", target: "co4", file: PROVIDER, edits: [["if (!isBusy(e) || db.isTransaction) {", "if (!isBusy(e)) {"]], expect: "was not refused for the lock" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-commit-off-loop-mutants-${process.pid}`)
const EXACT = {
  "commit-on-loop": ["CO-1 a store write waits for its commit, held off the loop, while the loop ticks and a timer fires on time", "CO-2 on a host, while a commit is held off the loop, its HTTP port answers on time, and a call answers once the commit has", "CO-3 a test's own write that meets the store's held commit waits for the lock, with the loop running, and is made once the commit is", "CO-4 a test's write inside its own open transaction that meets the store's held commit is refused, not retried"],
  "commit-on-loop-http": ["CO-1 a store write waits for its commit, held off the loop, while the loop ticks and a timer fires on time", "CO-2 on a host, while a commit is held off the loop, its HTTP port answers on time, and a call answers once the commit has", "CO-3 a test's own write that meets the store's held commit waits for the lock, with the loop running, and is made once the commit is", "CO-4 a test's write inside its own open transaction that meets the store's held commit is refused, not retried"],
  "commit-on-loop-gap": ["CO-1 a store write waits for its commit, held off the loop, while the loop ticks and a timer fires on time", "CO-2 on a host, while a commit is held off the loop, its HTTP port answers on time, and a call answers once the commit has", "CO-3 a test's own write that meets the store's held commit waits for the lock, with the loop running, and is made once the commit is", "CO-4 a test's write inside its own open transaction that meets the store's held commit is refused, not retried"],
  "busy-refused": ["CO-3 a test's own write that meets the store's held commit waits for the lock, with the loop running, and is made once the commit is"],
  "busy-blocks": ["CO-3 a test's own write that meets the store's held commit waits for the lock, with the loop running, and is made once the commit is", "CO-4 a test's write inside its own open transaction that meets the store's held commit is refused, not retried"],
  "transaction-retried": ["CO-4 a test's write inside its own open transaction that meets the store's held commit is refused, not retried"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster commit-off-loop", root, logDir, folders: ["dist", "test", "node_modules/shem"], targets, mutants, timeout: 120_000 }))
