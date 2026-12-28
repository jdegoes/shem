// The mutants of the memory and SQLite burst clock (decision 261, ticket 281), each judged by test/adversarial79.ts
// (built, dist/test/adversarial79.js) in its own words:
// - burst-clock-unread: the clock is not read again after a delivery, however long the burst has run (the bug ADV79-1
//   was written for: a sleep started at the end of a burst of short deliveries counts from the burst's start; ADV79-1:
//   "it counted from the burst's start").
// On a private copy of the package (test/mutant-run.mjs): a control first, the checks unmutated; a crash, a timeout or
// no verdict is a harness error. Self-test: the clock not read again after a function's answer, which ADV79-1's burst
// never meets (it calls no function), must leave ADV79-1 passing and be reported not caught.
// Run after `npm run build`: node test/adversarial79-mutants.mjs [log dir]. Exits 1 when one is not caught or does not
// apply, 2 when the control fails.
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `adversarial79-mutants-${process.pid}`)
const file = "dist/src/shem/internal/local.js"
const test = "dist/test/adversarial79.js"
const targets = {
  burst: { test, check: "ADV79-1", style: "tap" }
}
const mutants = [
  { name: "burst-clock-unread", target: "burst", file, edits: [["                    if (now - (this.burstNow ?? began) > SLOW_DELIVERY)\n                        this.burstNow = now;\n", "                    void now;\n"]], expect: "it counted from the burst's start" },
  { name: "self-test-wrong-target", target: "burst", file, edits: [["            if (this.draining)\n                this.burstNow = Date.now();\n", "            void this.draining;\n"]], expect: "it counted from the burst's start", selfTest: true }
]
// (each mutant's exact set of failing checks, as a run of this batch's target printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "burst-clock-unread": ["ADV79-1 memory"]
}
process.exit(runBatch({ exact: EXACT, title: "adversarial79", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 120_000 }))
