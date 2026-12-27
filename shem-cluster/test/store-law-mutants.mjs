// The mutants of the store laws ticket 113 found unchecked (its law list), applied to a private copy of the built
// provider (dist/src/shem-cluster.js; ../../shem/test/mutant-run.mjs), each caught only when its check fails in its own
// words:
// - `connection-per-open`: every open of a file makes a connection of its own, as before decision 426 (SQ7: "connections
//   opened on the file in one process");
// - `not-single`: a lock operation asked while one of its kind is in flight starts another (decision 436's "at most one
//   refresh and one heartbeat in flight", `single`; LO23: "refresh transactions for");
// - `lease-unchecked`: a fenced save no longer checks its shard's own lease, only its generation (decision 430: a
//   lapsed shard's writes are refused; LO24: "past the lease less the margin").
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
  LO23: { test: "dist/test/lock-ops.js", check: "LO23", style: "tap", env: { SHEM_LOCK_OPS_ONLY: "LO23" } },
  LO24: { test: "dist/test/lock-ops.js", check: "LO24", style: "tap", env: { SHEM_LOCK_OPS_ONLY: "LO24" } }
}
const mutants = [
  { name: "connection-per-open", target: "SQ7", file: SRC, edits: [["let f = openFiles.get(key);", "let f = undefined;"]], expect: "connections opened on the file in one process" },
  { name: "not-single", target: "LO23", file: SRC, edits: [["if (mark !== undefined && current !== undefined)", "if (false)"]], expect: "refresh transactions for" },
  { name: "lease-unchecked", target: "LO24", file: SRC, edits: [["if (!stillHeld(runner, shard) || putFenced.run(id, snap, now, now, shard, token).changes === 0)", "if (putFenced.run(id, snap, now, now, shard, token).changes === 0)"]], expect: "past the lease less the margin" }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const original = readFileSync(join(root, SRC), "utf8")
  const stale = mutants.filter((m) => m.edits.some(([from]) => original.split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - store-law mutants: not found once (the provider changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - store-law mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args[0] ?? join(tmpdir(), `store-law-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "connection-per-open": ["SQ7 two runners' SQL clients and Stores and the message storage's collector on one file open one connection to it in this process"],
  "lease-unchecked": ["LO24 a fenced write is judged against its own shard's lapse"],
  "not-single": ["LO23 a runner's lease keeping has at most one refresh, one heartbeat and one acquire in flight"]
}
process.exit(runBatch({ exact: EXACT, title: "store laws", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
