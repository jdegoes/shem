// The mutants of the order of ending in test/compose-more.ts's race and zip checks (ticket 299), each judged by that
// file (built, dist/test/compose-more.js) in its own words. Which part ends first is set there by latches, not by a
// clock, so swapping it must change what the check sees:
// - c1-far-first: on tea, far ends first instead of near, so far answers (C1: "near ends first and answers");
// - c2-near-fails-first: on caviar, near fails first and far last, so far's is the error (C2: "near fails last");
// - c3-rev-swapped: race(far, near) is run with the order of ending swapped, so the two outcomes differ (C3:
//   "race(near, far) is race(far, near)");
// - c4-near-fails-first: in zip on caviar, near fails first, so near's is the error (C4: "stock fails first");
// - c5-zr-near-fails-first: the right-nested zip on caviar has near fail first, so the nestings differ (C5).
// On a private copy of the package (test/mutant-run.mjs): a control first, the checks unmutated; a crash, a timeout or
// no verdict is a harness error. Self-test: a mutant of C6 (map's expected result), which C2 never meets, must leave C2
// passing and be reported not caught.
// Run after `npm run build`: node test/compose-order-mutants.mjs [--check] [log dir]. Exits 1 when one is not caught
// or does not apply, 2 when the control fails.
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const test = "dist/test/compose-more.js"
const targets = {
  C1: { test, check: "C1", style: "seq" },
  C2: { test, check: "C2", style: "seq" },
  C3: { test, check: "C3", style: "seq" },
  C4: { test, check: "C4", style: "seq" },
  C5: { test, check: "C5", style: "seq" }
}
const mutants = [
  { name: "c1-far-first", target: "C1", file: test, edits: [["tea: [\"near\"],", "tea: [\"far\"],"]], expect: "C1 tea: near ends first and answers" },
  { name: "c2-near-fails-first", target: "C2", file: test, edits: [["caviar: [\"far\", \"near\"]", "caviar: [\"near\", \"far\"]"]], expect: "C2 caviar: near fails last, its error" },
  { name: "c3-rev-swapped", target: "C3", file: test, edits: [["const revOrder = raceOrder[item];", "const revOrder = raceOrder[item].map((p) => p === \"near\" ? \"far\" : \"near\");"]], expect: "C3 tea: race(near, far) is race(far, near)" },
  { name: "c4-near-fails-first", target: "C4", file: test, edits: [["item === \"caviar\" ? [\"stock\"] : [\"near\", \"stock\"];", "item === \"caviar\" ? [\"near\"] : [\"near\", \"stock\"];"]], expect: "C4 caviar: stock fails first, its error" },
  { name: "c5-zr-near-fails-first", target: "C5", file: test, edits: [["const zrOrder = zipOrder(item);", "const zrOrder = item === \"caviar\" ? [\"near\"] : zipOrder(item);"]], expect: "C5 caviar: zip(zip(near, stock), label) is zip(near, zip(stock, label))" },
  { name: "self-test-map", target: "C2", file: test, edits: [["assert.equal(yield* shown({ item: \"tea\" }), \"$3\");", "assert.equal(yield* shown({ item: \"tea\" }), \"$4\");"]], expect: "C2 caviar: near fails last, its error", selfTest: true }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([from]) => readFileSync(join(root, m.file), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - compose-order mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - compose-order mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `compose-order-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch prints it: test/mutant-run.mjs, ticket
// 171)
const EXACT = {
  "c1-far-first": ["C1 race", "C10 provide", "C2 race", "C3 race", "C4 zip", "C5 zip is associative up to the tuple's shape", "C6 map", "C7 mapInput", "C8 taggedUnion", "C9 a definition, a streaming part, and cases of another composite are refused"],
  "c2-near-fails-first": ["C10 provide", "C2 race", "C3 race", "C4 zip", "C5 zip is associative up to the tuple's shape", "C6 map", "C7 mapInput", "C8 taggedUnion", "C9 a definition, a streaming part, and cases of another composite are refused"],
  "c3-rev-swapped": ["C10 provide", "C3 race", "C4 zip", "C5 zip is associative up to the tuple's shape", "C6 map", "C7 mapInput", "C8 taggedUnion", "C9 a definition, a streaming part, and cases of another composite are refused"],
  "c4-near-fails-first": ["C10 provide", "C4 zip", "C5 zip is associative up to the tuple's shape", "C6 map", "C7 mapInput", "C8 taggedUnion", "C9 a definition, a streaming part, and cases of another composite are refused"],
  "c5-zr-near-fails-first": ["C10 provide", "C5 zip is associative up to the tuple's shape", "C6 map", "C7 mapInput", "C8 taggedUnion", "C9 a definition, a streaming part, and cases of another composite are refused"]
}
process.exit(runBatch({ exact: EXACT, title: "compose-order", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 120_000 }))
