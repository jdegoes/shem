// Runs a suite's test files one after another, as `npm test` (`node test/run.mjs test`) and `npm run properties`
// (`node test/run.mjs properties`) do, and fails it on the first file that fails or hangs: a hang must fail, not sit
// silent. A file that prints nothing for longer than its deadline (a few times the longest it was measured silent;
// `SILENT`) is hung: the runner (Shem's test/run-file.mjs, which every package's runner uses) names it, shows the
// last lines it printed and what keeps it alive, kills it and every process it started (Miniflare's workerd too), and
// exits 1.
//
//   node test/run.mjs <test|properties> [file ...]   the suite, or only its steps that run the files named
//   SHEM_RUN_TIMES=1                                 also print each file's time and its longest silence
//   SHEM_RUN_SILENT_MS=<ms>                          one deadline for every file, in place of `SILENT`
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { deadline, runFile } from "../../shem/test/run-file.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")

// A step: `ENV=value` words, then node's own arguments, then the file under test/.
const suites = {
  test: [
    "miniflare.mjs", "park-intercept.mjs", "adversarial.mjs", "adversarial3.mjs", "adversarial4.mjs",
    "adversarial5.mjs", "adversarial8.mjs", "adversarial9.mjs", "adversarial10.mjs", "adversarial16.mjs",
    "adversarial17.mjs", "adversarial18.mjs", "adversarial20.mjs", "adversarial24.mjs", "adversarial26.mjs",
    "adversarial27.mjs", "adversarial30.mjs", "adversarial36.mjs", "adversarial45.mjs", "adversarial46.mjs",
    "adversarial51.mjs", "adversarial52.mjs", "adversarial53.mjs", "adversarial61.mjs", "adversarial64.mjs",
    "adversarial78.mjs", "adversarial79.mjs", "adversarial80.mjs", "adversarial83.mjs", "adversarial84.mjs",
    "adversarial85.mjs", "adversarial86.mjs", "adversarial89.mjs", "adversarial92.mjs", "adversarial94.mjs",
    "adversarial95.mjs", "adversarial102.mjs", "adversarial103.mjs", "adversarial104.mjs", "adversarial108.mjs",
    "adversarial109.mjs", "adversarial110.mjs", "adversarial112.mjs", "adversarial113.mjs", "adversarial118.mjs",
    "adversarial121.mjs", "adversarial129.mjs", "adversarial-drop307.mjs", "ticket4-abort.mjs", "ticket8-outbox.mjs",
    "ticket9-functions.mjs", "ticket14-trigger-at.mjs", "ticket15-http.mjs", "ticket17-implementation.mjs",
    "ticket22-startup.mjs", "ticket23-functions.mjs", "evicted-mid-call.mjs", "reconnect-bounds.mjs",
    "reconnect-streams.mjs", "trigger-at-first.mjs", "abort-during-begin.mjs", "element-count-refused.mjs",
    "stream-bounds.mjs", "actor-stream-bounds.mjs", "actor-backpressure.mjs", "held-bound.mjs", "leases.mjs",
    "torn-stop.mjs", "room-waits.mjs", "held-answer.mjs", "stream-runs.mjs", "ends-scan.mjs", "alarm-refused.mjs",
    "trigger-refused.mjs", "ticket25-actor-trigger-at.mjs", "properties-addresses.mjs", "properties-timers.mjs",
    "properties-limits.mjs", "SHEM_PROPERTY_FAST=1 properties-consistency.mjs",
    "SHEM_PROPERTY_FAST=1 properties-values.mjs",
  ],
  properties: [
    "properties-addresses.mjs", "properties-timers.mjs", "properties-crashes.mjs", "properties-limits.mjs",
    "properties-delivery.mjs", "properties-refusals.mjs", "properties-consistency.mjs", "properties-faults.mjs",
    "properties-values.mjs",
    "SHEM_CF_LIMITS=kv --import ./test/limits-register.mjs properties-addresses.mjs",
    "SHEM_CF_LIMITS=kv --import ./test/limits-register.mjs properties-timers.mjs",
    "SHEM_CF_LIMITS=sqlite --import ./test/limits-register.mjs properties-addresses.mjs",
    "SHEM_CF_LIMITS=sqlite --import ./test/limits-register.mjs properties-timers.mjs",
  ],
}

// How long a file may print nothing before it is hung, in seconds: 2 minutes, or a few times the longest silence
// measured for it (SHEM_RUN_TIMES=1), where that is longer.
// (measured on 2026-12-14, one file at a time: its longest silence, then the deadline about three times that)
const SILENT = {
  // (RB-CF3 waits out a caller's 40 tries, about three minutes, printing nothing: silent 188 s)
  "reconnect-bounds.mjs": 600,
  // (each prints once its runs are all done: silent 455 s, 150 s (45 s with SHEM_PROPERTY_FAST), 49 s)
  "properties-faults.mjs": 1500,
  "properties-consistency.mjs": 480,
  "properties-values.mjs": 180,
  // (silent 45 s)
  "properties-delivery.mjs": 180,
}

const parse = (step) => {
  const words = step.split(" ")
  const env = {}
  while (/^[A-Z_]+=/.test(words[0])) { const [k, v] = words.shift().split("="); env[k] = v }
  const file = words.pop()
  return { env, node: words, file }
}

const [suite, ...only] = process.argv.slice(2)
if (!suites[suite]) { console.error(`usage: node test/run.mjs <${Object.keys(suites).join("|")}> [file ...]`); process.exit(2) }
const steps = suites[suite].filter((step) => only.length === 0 || only.includes(parse(step).file))
for (const step of steps) {
  const { env, node, file } = parse(step)
  const { result } = await runFile({ cwd: root, node, file: `test/${file}`, env, silentMs: deadline(SILENT, file), name: step })
  if (result === "hung") { console.log(`[run] ${suite}: failed, test/${file} hung`); process.exit(1) }
  if (result !== "passed") { console.log(`[run] ${suite}: failed in test/${file} (${step})`); process.exit(1) }
}
console.log(`[run] ${suite}: ${steps.length} file${steps.length === 1 ? "" : "s"} passed`)
