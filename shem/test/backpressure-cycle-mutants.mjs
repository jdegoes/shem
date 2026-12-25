// The mutants of ticket 111's wait-for cycle check on memory and SQLite (`internal/local.ts`, `cycleFrom`,
// `checkCycle`), each judged by test/backpressure-cycle.ts (built, dist/test/backpressure-cycle.js) in its own words:
// - self-unchecked: a waiter never finds itself on the chain it waits on, so no cycle is ended (BC1: "was not ended");
// - dead-end-as-cycle: a chain of waits that ends at a party waiting on nobody counts as a cycle (BC4, the acyclic
//   chain: "an acyclic chain was ended");
// - window-ignored: a cycle through a function run is ended at its re-check whether or not the run took meanwhile
//   (BC5, the slow taker within its window: "was ended, after").
// On a private copy of the package (test/mutant-run.mjs): a control first, the checks unmutated; a crash, a timeout or
// no verdict is a harness error. Self-test: window-ignored judged by BC4, whose chain holds no run's wait, must leave
// BC4 passing and be reported not caught.
// Run after `npm run build`: node test/backpressure-cycle-mutants.mjs [--check] [log dir]. Exits 1 when one is not
// caught or does not apply, 2 when the control fails.
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const local = "dist/src/shem/internal/local.js"
const test = "dist/test/backpressure-cycle.js"
const targets = {
  BC1: { test, check: "BC1", style: "tap" },
  BC4: { test, check: "BC4", style: "tap" },
  BC5: { test, check: "BC5", style: "tap" }
}
const windowIgnored = [["if (quiet)\n", "if (true)\n"]]
const mutants = [
  { name: "self-unchecked", target: "BC1", file: local, edits: [["if (next === start)\n                    return path;\n", "\n"]], expect: "was not ended" },
  { name: "dead-end-as-cycle", target: "BC4", file: local, edits: [["            return undefined;\n        };\n        return go(start, [start]);", "            return path.length > 1 ? path : undefined;\n        };\n        return go(start, [start]);"]], expect: "an acyclic chain was ended" },
  { name: "window-ignored", target: "BC5", file: local, edits: windowIgnored, expect: "was ended, after" },
  { name: "self-test-window", target: "BC4", file: local, edits: windowIgnored, expect: "an acyclic chain was ended", selfTest: true }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([from]) => readFileSync(join(root, m.file), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - backpressure-cycle mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - backpressure-cycle mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `backpressure-cycle-mutants-${process.pid}`)
process.exit(runBatch({ title: "backpressure-cycle", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
