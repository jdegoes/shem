// The mutants of ticket 111's wait-for cycle check on memory and SQLite (`internal/local.ts`, `cycleFrom`,
// `checkCycle`), each judged by test/backpressure-cycle.ts (built, dist/test/backpressure-cycle.js) in its own words:
// - self-unchecked: a waiter never finds itself on the chain it waits on, so no cycle is ended (BC1: "was not ended");
// - dead-end-as-cycle: a chain of waits that ends at a party waiting on nobody counts as a cycle (BC5, the acyclic
//   chain of two actors: "an acyclic chain was ended");
// - run-as-party: a function run counted a party that waits on nobody, and a dead end a cycle, so the actor waiting on
//   a run is ended (BC3, the cycle through a run, which waits: "a cycle through a function run was ended").
// On a private copy of the package (test/mutant-run.mjs): a control first, the checks unmutated; a crash, a timeout or
// no verdict is a harness error. Self-test: dead-end-as-cycle judged by BC1, a real cycle of actors, which it still
// ends, must leave BC1 passing and be reported not caught.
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
  BC3: { test, check: "BC3", style: "tap" },
  BC4: { test, check: "BC4", style: "tap" },
  BC5: { test, check: "BC5", style: "tap" }
}
const deadEnd = [["            return undefined;\n        };\n        return go(start, [start]);", "            return path.length > 1 ? path : undefined;\n        };\n        return go(start, [start]);"]]
const mutants = [
  { name: "self-unchecked", target: "BC1", file: local, edits: [["if (next === start)\n                    return path;\n", "\n"]], expect: "was not ended" },
  { name: "dead-end-as-cycle", target: "BC5", file: local, edits: deadEnd, expect: "an acyclic chain was ended" },
  { name: "run-as-party", target: "BC3", file: local, edits: [...deadEnd, ["? `${keyOf({ actor: to.actor, key: respelled(this.impls.get(to.actor)?.definition, to.key) })}\\u0000${handle}` : undefined;", "? `${keyOf({ actor: to.actor, key: respelled(this.impls.get(to.actor)?.definition, to.key) })}\\u0000${handle}` : to.kind === \"function\" ? `\\u0002${handle}` : undefined;"]], expect: "a cycle through a function run was ended" },
  { name: "self-test-dead-end", target: "BC1", file: local, edits: deadEnd, expect: "an acyclic chain was ended", selfTest: true }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([from]) => readFileSync(join(root, m.file), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - backpressure-cycle mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - backpressure-cycle mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `backpressure-cycle-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "dead-end-as-cycle": ["BC5 memory, self-test"],
  "run-as-party": ["BC3 memory", "BC4 memory, self-test", "BC5 memory, self-test"],
  "self-unchecked": ["BC1 memory", "BC2 SQLite"]
}
process.exit(runBatch({ exact: EXACT, title: "backpressure-cycle", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
