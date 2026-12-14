// Runs every test file and checks each against its plan: how many `ok -`
// lines it prints (as code/shem/test/run.mjs does). These are the Effect
// Cluster checks that ran in Shem's core suite before the provider moved
// here, on Effect's in-process TestRunner; test/e2e.mjs runs real runners.
//
// A file that prints nothing for longer than its deadline (a few times the longest it was measured silent, `SILENT`,
// or 2 minutes) is hung, and fails the run: test/run-file.mjs names it, shows its last lines and what keeps it alive,
// and kills it with every process it started. `npm run properties` runs the property suites in full through it too.
//
//   node test/run.mjs [test|properties] [file ...]   the suite (`test` by default), or only the files named
//   SHEM_RUN_TIMES=1                                 also print each file's time and its longest silence
//   SHEM_RUN_SILENT_MS=<ms>                          one deadline for every file, in place of `SILENT`
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { deadline, runFile } from "../../shem/test/run-file.mjs"

const plan = {
  providers: 5, "cluster-parity": 2, ticket5: 1, ticket6: 2, ticket7: 1, ticket10: 2, ticket14: 5, ticket16: 1, ticket20: 2, ticket21: 1, ticket25: 1, ticket27: 1, "ticket27-end": 1, ticket28: 1, ticket29: 5, ticket30: 1, ticket31: 1, "held-bound": 6, "held-bound-http": 1, audit4: 8, "audit4-end-kill": 1, "audit4-killed": 1, "audit4-orphan": 1, "audit5-stall": 1, "audit6-stall": 2, "park-intercept": 2, adversarial3: 2, adversarial9: 2, adversarial34: 1, adversarial35: 1, adversarial36: 1,
  adversarial38: 1, adversarial48: 1, adversarial49: 2, adversarial52: 1, adversarial53: 1, limits: 3, adversarial65: 1, adversarial66: 3, adversarial67: 2, adversarial78: 1, adversarial89: 1, properties: 1, adversarial103: 1, adversarial106: 1, adversarial107: 1, adversarial108: 1, adversarial109: 4, adversarial113: 4, adversarial114: 3, adversarial115: 1, "adversarial-drop307": 2, adversarial116: 1, adversarial120: 1, adversarial121: 1, adversarial122: 1, adversarial123: 4, adversarial124: 10, adversarial125: 5, adversarial126: 4, adversarial128: 4, adversarial129: 4,
  // (pass 109: the fast variant of the new generators, each declared shape once (`SHEM_PROPERTY_FAST=1`); their full
  // runs are in `npm run properties`)
  "properties-consistency:fast": 3, "properties-bookkeeping:fast": 2, "properties-faults:fast": 2, "properties-values:fast": 2
}
// (`npm run properties`: the property suites, each run in full)
const properties = [ "properties", "properties-unhappy", "properties-timers", "properties-delivery",
  "properties-limits", "properties-consistency", "properties-bookkeeping", "properties-faults", "properties-values", ]
// How long a file may print nothing before it is hung, in seconds: 2 minutes, or a few times the longest silence
// measured for it (SHEM_RUN_TIMES=1), where that is longer
// (measured on 2026-12-14, one file at a time: its longest silence, then the deadline about three times that)
const SILENT = {
  // (npm test: silent 63 s and 40 s)
  "audit4-orphan": 200, "properties-faults:fast": 150,
  // (npm run properties: silent 149 s, 71 s, 94 s, 62 s, 101 s and 44 s)
  "properties-delivery": 450, "properties-limits": 210, "properties-consistency": 300, "properties-bookkeeping": 200,
  "properties-faults": 300, "properties-values": 150,
}

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const [suite = "test", ...only] = process.argv.slice(2)
if (suite !== "test" && suite !== "properties") { console.error("usage: node test/run.mjs [test|properties] [file ...]"); process.exit(2) }
// (`npm run properties`: each property suite in full, stopping at the first that fails, as its chain of commands did)
const entries = suite === "test" ? Object.entries(plan) : properties.map((file) => [file, undefined])
let failed = false
let total = 0
let todo = 0
for (const [file, expected] of entries.filter(([file]) => only.length === 0 || only.includes(file))) {
  // (`<file>:fast`: the file's fast variant)
  const [path, variant] = file.split(":")
  const { result, output } = await runFile({ cwd: root, file: `dist/test/${path}.js`, env: variant === "fast" ? { SHEM_PROPERTY_FAST: "1" } : {}, silentMs: deadline(SILENT, file), name: file })
  // (a property suite's check of a known bug prints `not ok - ... # TODO`: planned, and not a failure)
  const lines = output.split("\n")
  const passed = lines.filter((l) => l.startsWith("ok - ") || (l.startsWith("not ok - ") && l.includes(" # TODO "))).length
  const marked = lines.filter((l) => l.startsWith("not ok - ") && l.includes(" # TODO ")).length
  total += passed - marked
  todo += marked
  if (result === "hung") { console.log(`not ok - ${file}: hung`); failed = true }
  else if (result !== "passed") { console.log(`not ok - ${file}: exited with an error`); failed = true }
  else if (expected !== undefined && passed !== expected) { console.log(`not ok - ${file}: ${passed} passed, the plan is ${expected}`); failed = true }
  if (failed && suite === "properties") break
}
console.log(failed ? "FAILED" : `all ${total} passed${todo > 0 ? ` (and ${todo} checks of known bugs marked TODO)` : ""}`)
process.exit(failed ? 1 : 0)
