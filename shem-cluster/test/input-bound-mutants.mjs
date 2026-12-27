// The mutants of ticket 111's input bound on Effect Cluster, applied to a private copy of the built provider
// (dist/src/shem-cluster.js; ../../shem/test/mutant-run.mjs), each judged by test/input-bound.ts in its own words
// ("the bounds leave it": a sender went past what the bounds let it send):
// - caller-unbounded: a caller in Effect code sends as its input comes, what the actor saved it applied
//   (`~applied/<handle>`) ignored (IBC1);
// - streams-unbounded: an actor's turn never waits for room on its input to a request it made (IBC2);
// - taken-at-delivery: an element sent to a function run counts as applied once delivered, not once the run takes it
//   (IBC3);
// - fn-output-unbounded: a function run answers the actor that called it as it makes each element, what the actor
//   saved it read (`~read/<handle>`) ignored (IBC4).
// A control runs the checks unmutated first; a crash, a timeout or no verdict is a harness error. Self-test: the
// fn-output-unbounded edit judged by IBC1, which has no function run, must leave it passing and be reported not
// caught. `--check`: only that each edit applies once. Run after `npm run build`:
// node test/input-bound-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const SRC = "dist/src/shem-cluster.js"
const test = "dist/test/input-bound.js"
const targets = {
  IBC1: { test, check: "IBC1", style: "tap" },
  IBC2: { test, check: "IBC2", style: "tap" },
  IBC3: { test, check: "IBC3", style: "tap" },
  IBC4: { test, check: "IBC4", style: "tap" }
}
const expect = "the bounds leave it"
const fnOutput = [["return x.gone === true || hasRoom(sentOut.n", "return true || hasRoom(sentOut.n"]]
const mutants = [
  { name: "caller-unbounded", target: "IBC1", file: SRC, edits: [["return a.gone === true || hasInputRoom(sentHeld.n", "return true || hasInputRoom(sentHeld.n"]], expect },
  { name: "streams-unbounded", target: "IBC2", file: SRC, edits: [["return a.gone === true || hasInputRoom(b.n - a.n, b.chars - a.chars, count, chars);", "return true;"]], expect },
  { name: "taken-at-delivery", target: "IBC3", file: SRC, edits: [
    ["input.offer(s.v, takenOne(sizeOf(s.v)));", "takenOne(sizeOf(s.v))(); input.offer(s.v, undefined);"],
    ["input.offer(value, takenOne(sizeOf(value)));", "takenOne(sizeOf(value))(); input.offer(value, undefined);"]], expect },
  { name: "fn-output-unbounded", target: "IBC4", file: SRC, edits: fnOutput, expect },
  { name: "self-test-fn-output", target: "IBC1", file: SRC, edits: fnOutput, expect, selfTest: true }
]
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([from]) => readFileSync(join(root, m.file), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - input-bound mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - input-bound mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-input-bound-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "caller-unbounded": ["IBC1 Cluster", "IBC2 Cluster", "IBC3 Cluster"],
  "fn-output-unbounded": ["IBC4 Cluster"],
  "streams-unbounded": ["IBC2 Cluster", "IBC3 Cluster"],
  "taken-at-delivery": ["IBC3 Cluster"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster input-bound", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
