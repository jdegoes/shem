// The mutant of ticket 159's law on Effect Cluster, as ticket 123 makes it (a runner's lease is its process's life),
// applied to a private copy of the built provider (dist/src/shem-cluster.js; ../../shem/test/mutant-run.mjs), judged
// by test/frozen-writer.ts in its own words ("said its lease lapsed": a runner let its shards go while the file was
// frozen):
// - lapse-by-time: a runner's shards lapse by time though it judges and is judged by its process (`stillHeld` ignores
//   `Leases.timed`), so the freeze makes it let them go (FW1).
// - refresh-renews-half: a refresh renews the first half of the locks it holds, the rest not (FW1: "renewed only",
//   ticket 457: the renewal judged by each runner's first refresh, not a fixed 4 s);
// - refresh-stuck: an operation that took 5 s or more (the refresh the freeze held) leaves its mark, so it is answered
//   to every refresh asked after it, and none is made again (FW1: "not renewed within the lease").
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
  { name: "refresh-renews-half", target: "FW1", file: SRC, edits: [["where address = ? and shard_id in (${quoted(held)}) returning shard_id`", "where address = ? and shard_id in (${quoted(held.slice(0, Math.ceil(held.length / 2)))}) returning shard_id`"]], expect: "renewed only" },
  { name: "refresh-stuck", target: "FW1", file: SRC, edits: [["const m = {};\n                mark = m;", "const m = {}, t0 = performance.now();\n                mark = m;"], ["if (mark === m) {\n                    mark = undefined;", "if (mark === m && performance.now() - t0 < 5000) {\n                    mark = undefined;"]], expect: "not renewed within the lease" },
  { name: "self-test-turn-alone", target: "FW1", file: SRC, edits: [["save: () => together(() => {", "save: () => ((body) => body())(() => {"]], expect, selfTest: true }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-frozen-writer-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "lapse-by-time": ["FW1 a writer stopped holding the file's write lock freezes the file's other writers, and each runner keeps its shards; once it lets the lock go, every runner renews all its own locks at its first refresh, within its lease, and no write is lost or doubled"],
  "refresh-renews-half": ["FW1 a writer stopped holding the file's write lock freezes the file's other writers, and each runner keeps its shards; once it lets the lock go, every runner renews all its own locks at its first refresh, within its lease, and no write is lost or doubled"],
  "refresh-stuck": ["FW1 a writer stopped holding the file's write lock freezes the file's other writers, and each runner keeps its shards; once it lets the lock go, every runner renews all its own locks at its first refresh, within its lease, and no write is lost or doubled"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster frozen-writer", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
