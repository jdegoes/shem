// The mutants of a SQLite store shared by processes (ticket 304), judged by test/sqlite-store-shared.ts (built,
// dist/test/sqlite-store-shared.js) in its own words:
// - busy-not-retried: a write that meets another process's write lock fails "database is locked" again, as before
//   ticket 304, so the savers held by the latch fail (case (2): "every process saved");
// - retry-gives-up-at-5s: a write that has met the lock for more than 5000 ms fails, as the store's busy timeout 5000
//   did before ticket 304 (ticket 389), so the first saver, held past 5 s, fails (case (2): "every process saved");
// - write-waits-in-sqlite: the writes' connection waits for the lock in SQLite (busy timeout 5000), the synchronous
//   wait ticket 304 removed, so the event loop stops while the lock is held (case (4): "the event loop's longest
//   pause");
// - read-no-wait: the reads' connection does not wait (busy timeout 0), so a load fails while a connection rebuilds the
//   WAL's index for a moment (case (5): "the load did not fail");
// - read-wait-unbounded: the reads' connection waits five seconds, past the guide's bound, so a load held past the
//   bound waits until the lock is let go (case (5): "held past the bound, the load fails");
// - stale-wal-taken: a WAL beside no file is not refused, so a fresh store takes it up (case (6): "the store is
//   refused");
// - store-not-closed: the store's connections are not closed with its scope, so its WAL stays (case (7): "no WAL files
//   left"; and case (9), as the store stays usable past its scope);
// - reads-stale-snapshot: the reads' connection keeps one read transaction open from its first read, so a load reads
//   that snapshot, not the store's writes since (case (8): "a load right after save");
// - late-use-unguarded: a store used after its scope closed is not refused by name, so a read meets SQLite's "statement
//   has been finalized" instead (case (9): "a read").
// On a private copy of the package (test/mutant-run.mjs): a control first, the check unmutated; a crash, a timeout or
// no verdict is a harness error. Run after `npm run build`: node test/sqlite-store-shared-mutants.mjs [log dir]. Exits 1
// when one is not caught or does not apply, 2 when the control fails.
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `sqlite-store-shared-mutants-${process.pid}`)
const launch = "dist/src/shem/internal/launch.js"
const targets = {
  shared: { test: "dist/test/sqlite-store-shared.js", check: "six processes saving to one store file at once all succeed, each having met another's write lock, held past 5 s", style: "tap" },
  loop: { test: "dist/test/sqlite-store-shared.js", check: "while another process holds the write lock, saves and loads go on and the event loop never waits on it", style: "tap" },
  read: { test: "dist/test/sqlite-store-shared.js", check: "a load waits for a connection rebuilding the WAL's index, and fails at 500 ms while it is still held", style: "tap" },
  stale: { test: "dist/test/sqlite-store-shared.js", check: "a store whose file is gone but whose WAL files are left is refused, naming them, and nothing is made or deleted", style: "tap" },
  closed: { test: "dist/test/sqlite-store-shared.js", check: "a store closed with its scope leaves its file in WAL mode, with no WAL beside it, and its entries in it", style: "tap" },
  ryw: { test: "dist/test/sqlite-store-shared.js", check: "a load right after a save returns what it saved, while another process holds the write lock", style: "tap" },
  late: { test: "dist/test/sqlite-store-shared.js", check: "a store used after its scope closed is refused, naming that, for a read, a write, and a write's effect run late", style: "tap" }
}
const readWait = "r.exec(`pragma busy_timeout = ${sqliteTesting()?.readWait?.() ?? SQLITE_READ_WAIT}`);"
const mutants = [
  { name: "busy-not-retried", target: "shared", file: launch, edits: [["if (open())\n                return Effect.die(e);", "return Effect.die(e);"]], expect: "every process saved" },
  { name: "retry-gives-up-at-5s", target: "shared", file: launch, edits: [["    const attempt = (n) => Effect.suspend(() => {", "    const start = Date.now();\n    const attempt = (n) => Effect.suspend(() => {"], ["if (open())\n                return Effect.die(e);", "if (open() || Date.now() - start > 5000)\n                return Effect.die(e);"]], expect: "every process saved" },
  { name: "write-waits-in-sqlite", target: "loop", file: launch, edits: [['w.exec("pragma busy_timeout = 0");', 'w.exec("pragma busy_timeout = 5000");']], expect: "the event loop's longest pause" },
  { name: "read-no-wait", target: "read", file: launch, edits: [[readWait, 'r.exec("pragma busy_timeout = 0");']], expect: "the load did not fail" },
  { name: "read-wait-unbounded", target: "read", file: launch, edits: [[readWait, 'r.exec("pragma busy_timeout = 5000");']], expect: "held past the bound, the load fails" },
  { name: "stale-wal-taken", target: "stale", file: launch, edits: [["if (stale.length > 0)", "if (false)"]], expect: "the store is refused" },
  { name: "store-not-closed", target: "closed", file: launch, edits: [["if (db.isOpen)\n        db.close();", "void db;"]], expect: "no WAL files left" },
  { name: "late-use-unguarded", target: "late", file: launch, edits: [["const usable = () => { if (!w.isOpen)", "const usable = () => { if (false)"]], expect: "a read" },
  { name: "reads-stale-snapshot", target: "ryw", file: launch, edits: [[readWait, readWait + ' r.exec("begin");']], expect: "a load right after save" }
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "busy-not-retried": ["a load right after a save returns what it saved, while another process holds the write lock", "a store's save waits for another process's write lock on its file, then succeeds", "six processes saving to one store file at once all succeed, each having met another's write lock, held past 5 s", "two processes each reading then writing one entry, past another's write lock, both finish and lose no write", "while another process holds the write lock, saves and loads go on and the event loop never waits on it"],
  "retry-gives-up-at-5s": ["six processes saving to one store file at once all succeed, each having met another's write lock, held past 5 s"],
  "write-waits-in-sqlite": ["a load right after a save returns what it saved, while another process holds the write lock", "while another process holds the write lock, saves and loads go on and the event loop never waits on it"],
  "read-no-wait": ["a load waits for a connection rebuilding the WAL's index, and fails at 500 ms while it is still held"],
  "read-wait-unbounded": ["a load waits for a connection rebuilding the WAL's index, and fails at 500 ms while it is still held"],
  "stale-wal-taken": ["a store whose file is gone but whose WAL files are left is refused, naming them, and nothing is made or deleted"],
  "store-not-closed": ["a store closed with its scope leaves its file in WAL mode, with no WAL beside it, and its entries in it", "a store used after its scope closed is refused, naming that, for a read, a write, and a write's effect run late"],
  "late-use-unguarded": ["a store used after its scope closed is refused, naming that, for a read, a write, and a write's effect run late"],
  "reads-stale-snapshot": ["a load right after a save returns what it saved, while another process holds the write lock", "a load waits for a connection rebuilding the WAL's index, and fails at 500 ms while it is still held", "two processes each reading then writing one entry, past another's write lock, both finish and lose no write", "while another process holds the write lock, saves and loads go on and the event loop never waits on it"]
}
process.exit(runBatch({ exact: EXACT, title: "sqlite-store-shared", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
