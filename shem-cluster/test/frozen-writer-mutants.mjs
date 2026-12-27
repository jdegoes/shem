// The mutant of ticket 159's law on Effect Cluster, as ticket 123 makes it (a runner's lease is its process's life),
// applied to a private copy of the built provider (dist/src/shem-cluster.js; ../../shem/test/mutant-run.mjs), judged
// by test/frozen-writer.ts in its own words ("said its lease lapsed": a runner let its shards go while the file was
// frozen):
// - lapse-by-time: a runner's shards lapse by time though it judges and is judged by its process (`stillHeld` ignores
//   `Leases.timed`), so the freeze makes it let them go (FW1).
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
const expect = "said its lease lapsed"
const mutants = [
  { name: "lapse-by-time", target: "FW1", file: SRC, edits: [["return at !== undefined && (!l.timed || performance.now() < at + l.lease - LEASE_MARGIN);", "return at !== undefined && (performance.now() < at + l.lease - LEASE_MARGIN);"]], expect },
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
  "lapse-by-time": ["FW1 a writer stopped holding the file's write lock freezes the file's other writers, and each runner keeps its shards; once it lets the lock go, every runner renews its own locks within the refresh interval and a statement's margin, and no write is lost or doubled"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster frozen-writer", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
