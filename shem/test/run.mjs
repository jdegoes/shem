// Runs every test file and checks each against its plan: how many `ok -`
// lines it prints. A file that fails exits non-zero; a file that stops
// early (say, its program waits on something that never comes and Node
// runs out of work) exits zero, so only the plan catches it. The property
// suites (test/properties/) print a known bug's check as `not ok - ... # TODO`:
// it counts towards the plan and does not fail the run.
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
import { deadline, runFile } from "./run-file.mjs"

const plan = {
  shem: 9, compose: 8, "compose-more": 10, "compose-actors": 5, "compose-unions": 6, "tools-clients": 3, "intercept-clients": 7, "intercept-server": 17, park: 13, forms: 6, launch: 8, "by-name": 2, workspace: 6, harness: 6, model: 2,
  idempotency: 2, durability: 2, recovery: 3, "fn-trigger-at": 6, "unlisted-store": 3, policy: 5, providers: 5, flue: 12,
  mcp: 4, "claude-agent": 8, "claude-agent-tools": 9, "open-mic": 4, guide: 7, machine: 7, modes: 9, "budget-harness": 1, robustness: 16, crashes: 1, "cluster-parity": 1, cli: 2, "http-client": 4, "http-receipts": 3, "receipt-interrupt": 4, "http-trigger-at": 3, "http-actor-trigger-at": 3, "http-trigger-protocol": 5, "consistency-judge": 5, adversarial: 6, adversarial2: 7, adversarial3: 8, adversarial4: 4, adversarial5: 4, adversarial6: 3, adversarial7: 3, adversarial8: 6, adversarial9: 5, adversarial10: 3, adversarial11: 5, adversarial12: 5, adversarial13: 4, adversarial14: 2, adversarial15: 4, adversarial16: 5, adversarial17: 5, adversarial18: 2, adversarial19: 1, adversarial20: 2, adversarial21: 4, adversarial22: 5, adversarial23: 4, adversarial24: 5, adversarial25: 9, adversarial26: 7, adversarial27: 2, adversarial28: 4, adversarial29: 3, adversarial30: 2, adversarial31: 1, adversarial32: 2, adversarial33: 2, adversarial34: 5, adversarial35: 2, adversarial36: 2, adversarial37: 1, adversarial38: 3, adversarial39: 2, adversarial40: 4, adversarial41: 2, adversarial42: 2, adversarial43: 4, adversarial44: 3, adversarial45: 3, adversarial46: 3, adversarial47: 2, adversarial48: 4, adversarial49: 5, adversarial50: 3, adversarial51: 1, adversarial52: 1, adversarial53: 1, adversarial55: 2, adversarial56: 2, adversarial57: 1, adversarial58: 3, adversarial59: 1, adversarial60: 1, adversarial61: 2, adversarial62: 2, adversarial63: 2, adversarial66: 1, adversarial67: 1, adversarial68: 2, adversarial69: 2, adversarial70: 2, adversarial71: 2, adversarial72: 3, adversarial74: 3, adversarial75: 1, adversarial76: 4, adversarial78: 4, adversarial79: 2, adversarial80: 2, adversarial81: 3, adversarial82: 4, adversarial88: 4, adversarial89: 3, adversarial90: 4, adversarial91: 7, adversarial92: 3, adversarial93: 4, adversarial94: 3, adversarial95: 2, adversarial96: 7, adversarial97: 9, adversarial98: 8, adversarial99: 7, adversarial100: 4, "properties/schemas": 11, "properties/arrivals": 11, "properties/providers": 4, "properties/lifetimes": 4, "properties/lifetimes-values": 4, "properties/names": 5, "properties/harness": 6, "properties/json-grammar": 2, "properties/structured": 4, "properties/restarts": 5, "properties/types-grammar": 7, "properties/checkjson-sites": 2, "properties/unhappy": 4, "properties/addresses": 6, "properties/options": 5, adversarial101: 1, adversarial102: 8, "properties/timers": 5, "properties/workspace": 7, "properties/crashes": 3, adversarial103: 6, adversarial104: 6, adversarial105: 3, adversarial106: 5, adversarial107: 8, adversarial108: 6, "adversarial109-policy": 10, adversarial109: 3, adversarial110: 6, adversarial111: 9, adversarial112: 4, adversarial113: 8, adversarial114: 3, adversarial115: 2, "adversarial-drop307": 2, adversarial118: 2, adversarial119: 4, adversarial120: 4, adversarial121: 3, "adversarial121-proto": 5, adversarial122: 2, adversarial123: 3, adversarial124: 4, adversarial125: 3, "adversarial125-policy": 2, "adversarial126-policy": 2, adversarial127: 4, "adversarial127-twins": 3, "adversarial128-t": 3, adversarial128: 4, adversarial129: 4, "rerun-one-run": 6, "held-bound": 12, "held-bound-http": 1,
  // (pass 109: the fast variant of the newest generators, each declared shape once (`SHEM_PROPERTY_FAST=1`); their full
  // runs, every pair of shapes, are in `npm run properties`)
  "properties/delivery:fast": 6, "properties/types-requirements:fast": 2, "properties/types-slots:fast": 5, "properties/interrupts:fast": 8, "properties/limits:fast": 6,
  "properties/types-handlers:fast": 5, "properties/faults:fast": 6, "properties/bookkeeping:fast": 4, "properties/consistency:fast": 4, "properties/values:fast": 2,
  "properties/receipts:fast": 2, "properties/counts:fast": 2,
  // (pass 113: what Fn.toolkit's handlers need of a method tool's actor, every shape: 84 programs, a few seconds)
  "properties/types-tools": 2,
  // (pass 114: a receipt rebuilt from its parts attaches only to an invocation of its own method, every shape: 64 cases)
  "properties/receipt-parts": 2,
  // (pass 118: TestRuntime refuses another definition of a registered actor type's name, every shape; pass 119: registered before or after the entry is taken, 42 cases; and a function provided from another definition, 42 cases; pass 120: an actor's request to, and creation through, another definition of a registered name, on memory and TestRuntime, 63 cases)
  "properties/runtime-definitions": 8
}
// (`npm run properties`: the property suites, each run in full)
const properties = [ "properties/schemas", "properties/arrivals", "properties/providers", "properties/lifetimes",
  "properties/lifetimes-values", "properties/names", "properties/harness", "properties/json-grammar",
  "properties/structured", "properties/restarts", "properties/types-grammar", "properties/checkjson-sites",
  "properties/unhappy", "properties/addresses", "properties/options", "properties/timers", "properties/workspace",
  "properties/crashes", "properties/delivery", "properties/types-requirements", "properties/types-slots",
  "properties/interrupts", "properties/limits", "properties/types-handlers", "properties/faults",
  "properties/bookkeeping", "properties/policy", "properties/consistency", "properties/values", "properties/receipts",
  "properties/counts", "properties/types-tools", "properties/receipt-parts", "properties/runtime-definitions",
  "properties/twin-definitions", "properties/build-context", ]
// How long a file may print nothing before it is hung, in seconds: 2 minutes, or a few times the longest silence
// measured for it (SHEM_RUN_TIMES=1), where that is longer
// (measured on 2026-12-14, one file at a time: its longest silence, then the deadline about three times that)
const SILENT = {
  // (npm test: silent 44.5 s and 65.2 s)
  "properties/workspace": 150, "properties/faults:fast": 200,
  // (npm run properties: silent 197 s, 325 s, 49 s, 48 s and 41 s)
  "properties/interrupts": 600, "properties/faults": 1000, "properties/limits": 150, "properties/bookkeeping": 150,
  "properties/counts": 150,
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
