// The mutants of ticket 143's CU bounds (test/output-gate.ts, test/cu-bounds.ts), applied to core's built retry of a
// turn the store refused (node_modules/shem/dist/src/shem/internal/local.js, `retryBlocked`, which memory and SQLite
// run) in a private copy of the package (../../shem/test/mutant-run.mjs), each caught only in its own words:
// - `retry-too-soon`: the retry's timer waits half its delay. CU's after-the-fact judgement of the recorded refusals,
//   on the event loop's clock, finds a retry before its derived delay ("the gap is at least delay(i)").
// - `retry-dropped`: a refused turn is never tried again. No state CU reaches ends it without a retry, and no source
//   bounds how long a retry may take, so only the hang guard ends it: its line, naming CU, is the mutant's expected
//   words, after the guard's 4 minutes of silence (ticket 143).
// - `gate-process-wide` (ticket 305): every gate's send waits for the writes in flight of every gate in the process,
//   as before 305 (each gate's writes registered in one process-wide list, and `before` waiting on all of them),
//   applied to the built provider (dist/src/shem-cluster.js). CG-9 finds a held write of one actor holding another's
//   call ("a send of b waited on a's write").
// A control runs each target unmutated first; a crash, a timeout or no verdict is a harness error. `--check`: only that
// each edit applies once. Run after `npm run build`: node test/output-gate-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"
import { cuLimit, HANG_GUARD_MS } from "../dist/test/cu-bounds.js"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const LOCAL = "node_modules/shem/dist/src/shem/internal/local.js"
const PROVIDER = "dist/src/shem-cluster.js"
const env = { SHEM_OG_ONLY: "CU " }
const targets = {
  cu: { test: "dist/test/output-gate.js", check: "CU", style: "tap", env },
  guard: { test: "dist/test/output-gate.js", check: "output-gate hang guard", style: "tap", env },
  cg9: { test: "dist/test/output-gate.js", check: "CG-9", style: "tap", env: { SHEM_OG_ONLY: "CG-9 " } }
}
const mutants = [
  { name: "retry-too-soon", target: "cu", file: LOCAL, edits: [["            this.run();\n        }, pause);", "            this.run();\n        }, pause / 2);"]],
    expect: "the gap is at least delay(i)" },
  { name: "retry-dropped", target: "guard", file: LOCAL, edits: [["this.queue.unshift(...list);", "void list;"]],
    expect: "CU (memory) heard no store operation for 4 min" },
  { name: "gate-process-wide", target: "cg9", file: PROVIDER, edits: [
    ["        const mine = new Set();\n", "        const mine = new Set();\n        (globalThis.__shemGates ??= []).push(mine);\n"],
    ["            before: () => mine.size === 0 ? undefined : Effect.asVoid(Fiber.awaitAll([...mine])),", "            before: () => { const all = globalThis.__shemGates.flatMap((g) => [...g]); return all.length === 0 ? undefined : Effect.asVoid(Fiber.awaitAll(all)); },"]],
    expect: "a send of b waited on a's write" }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-output-gate-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch prints it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "retry-too-soon": ["CU memory, SQLite and Cluster alike"],
  "retry-dropped": ["CU memory, SQLite and Cluster alike", "output-gate hang guard"],
  "gate-process-wide": ["CG-9 a held write of one actor holds no send of another"]
}
// (a run's bound: CU's child limit, its derived waits and the hang guard, and the guard once more for the file's own
// work around the child, which no source bounds)
process.exit(runBatch({ exact: EXACT, title: "cluster output-gate", root, logDir, folders: ["dist", "test", "node_modules/shem"], targets, mutants, timeout: cuLimit() + HANG_GUARD_MS }))
