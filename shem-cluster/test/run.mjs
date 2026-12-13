// Runs every test file and checks each against its plan: how many `ok -`
// lines it prints (as code/shem/test/run.mjs does). These are the Effect
// Cluster checks that ran in Shem's core suite before the provider moved
// here, on Effect's in-process TestRunner; test/e2e.mjs runs real runners.
import { spawnSync } from "node:child_process"

const plan = {
  providers: 5, "cluster-parity": 2, ticket5: 1, ticket6: 2, ticket7: 1, ticket10: 2, ticket14: 5, ticket16: 1, ticket20: 2, ticket21: 1, ticket25: 1, ticket27: 1, "ticket27-end": 1, ticket28: 1, ticket29: 5, ticket30: 1, ticket31: 1, "held-bound": 6, "held-bound-http": 1, audit4: 8, "audit4-end-kill": 1, "audit4-killed": 1, "audit4-orphan": 1, "audit5-stall": 1, "audit6-stall": 2, "park-intercept": 2, adversarial3: 2, adversarial9: 2, adversarial34: 1, adversarial35: 1, adversarial36: 1,
  adversarial38: 1, adversarial48: 1, adversarial49: 2, adversarial52: 1, adversarial53: 1, limits: 3, adversarial65: 1, adversarial66: 3, adversarial67: 2, adversarial78: 1, adversarial89: 1, properties: 1, adversarial103: 1, adversarial106: 1, adversarial107: 1, adversarial108: 1, adversarial109: 4, adversarial113: 4, adversarial114: 3, adversarial115: 1, "adversarial-drop307": 2, adversarial116: 1, adversarial120: 1, adversarial121: 1, adversarial122: 1, adversarial123: 4, adversarial124: 10, adversarial125: 5, adversarial126: 4, adversarial128: 4, adversarial129: 4,
  // (pass 109: the fast variant of the new generators, each declared shape once (`SHEM_PROPERTY_FAST=1`); their full
  // runs are in `npm run properties`)
  "properties-consistency:fast": 3, "properties-bookkeeping:fast": 2, "properties-faults:fast": 2, "properties-values:fast": 2
}
let failed = false
let total = 0
let todo = 0
for (const [file, expected] of Object.entries(plan)) {
  // (`<file>:fast`: the file's fast variant)
  const [path, variant] = file.split(":")
  const r = spawnSync(process.execPath, [`dist/test/${path}.js`], { encoding: "utf8", env: variant === "fast" ? { ...process.env, SHEM_PROPERTY_FAST: "1" } : process.env })
  process.stdout.write(r.stdout)
  process.stderr.write(r.stderr)
  // (a property suite's check of a known bug prints `not ok - ... # TODO`: planned, and not a failure)
  const passed = r.stdout.split("\n").filter((l) => l.startsWith("ok - ") || (l.startsWith("not ok - ") && l.includes(" # TODO "))).length
  const marked = r.stdout.split("\n").filter((l) => l.startsWith("not ok - ") && l.includes(" # TODO ")).length
  total += passed - marked
  todo += marked
  if (r.status !== 0) { console.log(`not ok - ${file}: exited with ${r.status}`); failed = true }
  else if (passed !== expected) { console.log(`not ok - ${file}: ${passed} passed, the plan is ${expected}`); failed = true }
}
console.log(failed ? "FAILED" : `all ${total} passed${todo > 0 ? ` (and ${todo} checks of known bugs marked TODO)` : ""}`)
process.exit(failed ? 1 : 0)
