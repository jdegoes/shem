// The mutant of SB-4's lease bound on a waiting write (test/store-busy.ts, ticket 457), applied to a private copy of the
// built provider (dist/src/shem-cluster.js; ../../shem/test/mutant-run.mjs), caught only when its check fails in its
// own words:
// - `write-never-lapses`: a store write behind another process's lock never lapses, fenced or not: a fenced write
//   waits out the lock held past its runner's lease, refused only as it lands once the lock is let go ("past the
//   lease and one back-off": the claim is the wait's bound, the lease);
// - `stall-late`: a write of no shard is refused 300 ms past its lease, not at it ("turns of the event loop ran past the
//   lease": judged by the loop's turns past the lease, not a wall, ticket 457).
// A control runs the target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/store-busy-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const NAME = "SB-4 a fenced write behind another process's lock held past the lease fails Fenced within the lease, and a write of no shard Stalled at the lease, landing nothing"
const targets = { SB4: { test: "dist/test/store-busy.js", check: NAME, style: "tap" } }
const mutants = [
  { name: "write-never-lapses", target: "SB4", file: "dist/src/shem-cluster.js",
    edits: [["const lapsedOf = fenced ?? (", "const lapsedOf = (() => undefined) ?? fenced ?? ("]],
    expect: "past the lease and one back-off" },
  { name: "stall-late", target: "SB4", file: "dist/src/shem-cluster.js",
    edits: [["return waited >= max ? new Stalled(entry, max)", "return waited >= max + 300 ? new Stalled(entry, max)"]],
    expect: "turns of the event loop ran past the lease" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-store-busy-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "write-never-lapses": [NAME],
  "stall-late": [NAME]
}
process.exit(runBatch({ exact: EXACT, title: "cluster store-busy", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 240_000 }))
