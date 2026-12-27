// The mutants of `Http.provider` over a reset connection (ticket 134), each judged by test/ticket134-reset.ts (built,
// dist/test/ticket134-reset.js) in its own words:
// - not-resent: an attach is not sent again on a reset connection (RST1: "the attach was not resent").
// - reset-a-defect: a reset is not mapped to `Unavailable` (`lostOf` answers the raw failure; RST2: "died otherwise
//   than Unavailable").
// - calls-resent: a call is sent again on a reset connection, as an attach is (RST2: "it was resent").
// On a private copy of the package (test/mutant-run.mjs): a control first, the checks unmutated; a crash, a timeout or
// no verdict is a harness error. Self-test: a 409 read as a defect rather than interruption, which neither check
// meets, must leave RST2 passing and be reported not caught.
// Run after `npm run build`: node test/reset-mutants.mjs [log dir]. Exits 1 when one is not caught or does not apply, 2
// when the control fails.
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `reset-mutants-${process.pid}`)
const file = "dist/src/shem/Http.js"
const test = "dist/test/ticket134-reset.js"
const targets = {
  attach: { test, check: "RST1", style: "tap" },
  call: { test, check: "RST2", style: "tap" }
}
const mutants = [
  { name: "not-resent", target: "attach", file, edits: [["        if (!resend || stream !== undefined)\n            return once();", "        return once();"]], expect: "the attach was not resent" },
  { name: "reset-a-defect", target: "call", file, edits: [["        if (code === undefined)\n            return e;", "        if (code === undefined || true)\n            return e;"]], expect: "died otherwise than Unavailable" },
  { name: "calls-resent", target: "call", file, edits: [["stream, undefined, undefined, decode.receipt === true, keyed); };", "stream, undefined, undefined, true, keyed); };"]], expect: "it was resent" },
  { name: "self-test-wrong-target", target: "call", file, edits: [["            : status === 409 ? Effect.interrupt", "            : status === 409 ? Effect.die(new Error(\"409\"))"]], expect: "it was resent", selfTest: true }
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "calls-resent": ["RST2 a call with no key whose connection is reset fails Unavailable (Unconfirmed, ran), not as a raw defect, and is not resent"],
  "not-resent": ["RST1 an attach whose connection is reset before any answer is resent once on another, and answers its end"],
  "reset-a-defect": ["RST2 a call with no key whose connection is reset fails Unavailable (Unconfirmed, ran), not as a raw defect, and is not resent"]
}
process.exit(runBatch({ exact: EXACT, title: "reset", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
