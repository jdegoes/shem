// The mutants of commits made on the connection's thread (ticket 113; decision 768), each applied to a private copy
// of the built package (../../shem/test/mutant-run.mjs) and caught only when its check fails in its own words:
// - `sync-on-main`: a commit asked with `later` is made synchronously, its sync on the event loop, as before ticket
//   113 (CT1: "the event loop stopped");
// - `answered-early`: the store's writes are answered before their commit has run (CT2: "was answered and then
//   lost");
// - `answered-early-sql`: a SQL transaction (a group of one, or more) is answered before its commit has run (CT2:
//   "was answered and then lost").
// A control runs each check unmutated first; a crash, a timeout or no verdict is a harness error. Self-test: the store
// reads its waiting writes as the file holds them (no overlay), which CT1 and CT2 do not check: judged by CT1, it must
// be reported not caught.
// `--check`: only that each edit applies once. Run after `npm run build`: node test/commit-thread-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const TEST = "dist/test/commit-thread.js"
const THREAD = "dist/src/sqlite-thread.js"
const PROVIDER = "dist/src/shem-cluster.js"
const targets = { CT1: { test: TEST, check: "CT1", style: "tap" }, CT2: { test: TEST, check: "CT2", style: "tap" } }
const mutants = [
  { name: "sync-on-main", target: "CT1", file: THREAD, edits: [["later: (sql) => askLater({ op: \"exec\", sql }),", "later: (sql) => { try { ask({ op: \"exec\", sql }); return Promise.resolve(); } catch (e) { return Promise.reject(e); } },"]], expect: "the event loop stopped" },
  { name: "answered-early", target: "CT2", file: PROVIDER, edits: [["db.later(\"commit\").then(() => {\n        f.turn.released();\n        answer(made, outcomes);", "answer(made, outcomes);\n    db.later(\"commit\").then(() => {\n        f.turn.released();"]], expect: "was answered and then lost" },
  { name: "answered-early-sql", target: "CT2", file: PROVIDER, edits: [["db.later(\"COMMIT\").then(() => ended(undefined), (cause) => ended(cause));", "ended(undefined);\n        db.later(\"COMMIT\").then(() => { }, () => { });"]], expect: "was answered and then lost" },
  { name: "self-test-no-overlay", target: "CT1", file: PROVIDER, edits: [["const o = f.overlay.get(entry);\n    return o !== undefined ? o.value : miss();", "return miss();"]], expect: "the event loop stopped", selfTest: true }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => { const t = readFileSync(join(root, m.file), "utf8"); return m.edits.some(([from]) => t.split(from).length !== 2) }).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - commit-thread mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - commit-thread mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args[0] ?? join(tmpdir(), `commit-thread-mutants-${process.pid}`)
process.exit(runBatch({ title: "commit-thread", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
