// The mutants of a harness's spend (ticket 513: `spend` in `GET /<harness>/<key>`, what `shem inspect` prints), each
// applied to the built code and judged by test/harness-spend.ts (one by its property suite):
// - undeclared: `Harness.loop` does not declare its spend reader (dist/src/shem/Harness.js): SPEND1 finds no spend.
// - every-actor: `inspectedOf` gives every actor a spend, declared or not (dist/src/shem/internal/inspect.js), read
//   as a harness's: SPEND1 finds the counter with one.
// - default-limit: the limit is always 16 (Harness.js): SPEND3 finds the tight harness's limit 16, not 4.
// - every-method: the reader lists every invocation, not only prompts (Harness.js): the property suite
//   (test/properties/harness-spend.ts) finds a steer and a cancel among the prompts.
// - steps-unread: each prompt's steps read as 0 (Harness.js): SPEND2 finds 0 for the prompt held at step 3.
// Each runs on a private copy of the package (test/mutant-run.mjs): a control first, unmutated, and a mutant caught
// only when its check fails in its own words (`expect`). Self-test: the text line's separator changed (the two spaces
// before a handle become one, dist/src/shem/cli/inspect.js), which SPEND1 to SPEND3 do not read, must be reported not
// caught by SPEND1.
// Run after `npm run build` (npm test does): node test/harness-spend-mutants.mjs [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `harness-spend-mutants-${process.pid}`)
const test = "dist/test/harness-spend.js"
const targets = {
  spend1: { test, check: "SPEND1", style: "seq" },
  spend2: { test, check: "SPEND2", style: "seq" },
  spend3: { test, check: "SPEND3", style: "seq" },
  shapes: { test: "dist/test/properties/harness-spend.js", check: "inspect reads each harness snapshot's spend as its row describes it", style: "tap" }
}
const HARNESS = "dist/src/shem/Harness.js", INSPECT = "dist/src/shem/internal/inspect.js", TEXT = "dist/src/shem/cli/inspect.js"
const mutants = [
  { name: "undeclared", target: "spend1", file: HARNESS, edits: [["return declaringSpend(implementActor(definition)({", "return ((i) => i)(implementActor(definition)({"]], expect: "spend" },
  { name: "every-actor", target: "spend1", file: INSPECT, edits: [["readable && spendReaders.has(impl) ? { spend: spendReaders.get(impl)(", 'readable ? { spend: (spendReaders.get(impl) ?? (() => ({ unit: "steps", limit: 0, prompts: [] })))(']], expect: "a counter has no spend" },
  { name: "default-limit", target: "spend3", file: HARNESS, edits: [["    limit: maxSteps,", "    limit: 16,"]], expect: "limit" },
  { name: "every-method", target: "shapes", file: HARNESS, edits: [['.filter(([, i]) => i.path[0] === "prompt")', ""]], expect: "prompts" },
  { name: "steps-unread", target: "spend2", file: HARNESS, edits: [['steps: typeof steps === "number" ? steps : 0 }', "steps: 0 }"]], expect: "steps" },
  { name: "self-test-text-separator", target: "spend1", file: TEXT, edits: [["${d.spend.unit}  ${p.handle}", "${d.spend.unit} ${p.handle}"]], expect: "spend", selfTest: true }
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
// (a `seq` file ends at its first failure: each set is the check that failed and every one after it)
const CHECKS = [
  "SPEND1 inspect shows a loop harness's spend, its unit (model steps) and limit (maxSteps, 16 by default) and no prompt while none runs; an actor of another type has no spend key",
  "SPEND2 each running prompt is listed by its serving handle with the model steps it has taken (3 and 1, held there); reading runs no turn; a prompt that ends leaves the list",
  "SPEND3 a harness made with maxSteps 4 shows limit 4, and a prompt at its last step, 4 of 4, which then ends",
  "SPEND4 shem inspect prints a spend line for a harness"
]
const from = (i) => CHECKS.slice(i - 1)
const EXACT = {
  undeclared: from(1), "every-actor": from(1), "default-limit": from(3), "steps-unread": from(2),
  "every-method": [
    "inspect reads each harness snapshot's spend as its row describes it",
    "the comparison refuses a spend with a prompt dropped, an unserved or other method's state listed, a step too many, another limit or a key added",
    "the comparison's mutants"
  ]
}
process.exit(runBatch({ exact: EXACT, title: "harness-spend", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
