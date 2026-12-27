// The mutant of ticket 159's law on Effect Cluster, applied to a private copy of the built provider
// (dist/src/shem-cluster.js; ../../shem/test/mutant-run.mjs), judged by test/frozen-writer.ts in its own words
// ("not held again": some shard not renewed within the bound once the stopped writer let the file's lock go):
// - never-retaken: an acquire takes no shard this runner let go (`leases.dead`), so a runner whose lease lapsed while
//   the file was frozen never holds those shards again (FW1).
// A control runs the check unmutated first; a crash, a timeout or no verdict is a harness error. Self-test: ticket
// 111's turn-alone edit (a turn's writes one commit each), judged by FW1, which counts no commits, must leave it
// passing and be reported not caught. `--check`: only that each edit applies once. Run after `npm run build`:
// node test/frozen-writer-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = "dist/src/shem-cluster.js"
const targets = { FW1: { test: "dist/test/frozen-writer.js", check: "FW1", style: "tap" } }
const expect = "not held again"
const mutants = [
  { name: "never-retaken", target: "FW1", file: SRC, edits: [["const taking = asked.filter((s) => !releasedSince(s));", "const taking = asked.filter((s) => !releasedSince(s) && !leases.dead.has(s));"]], expect },
  { name: "self-test-turn-alone", target: "FW1", file: SRC, edits: [["save: () => together(() => {", "save: () => ((body) => body())(() => {"]], expect, selfTest: true }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([from]) => readFileSync(join(root, m.file), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - frozen-writer mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - frozen-writer mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-frozen-writer-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "never-retaken": ["FW1 a writer stopped holding the file's write lock freezes the file's other writers, and each runner lets its shards go; once it lets the lock go, every runner holds its shards again within the probe's interval, half of it, the acquisition loop's interval and three statements' margins, and no write is lost or doubled"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster frozen-writer", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
