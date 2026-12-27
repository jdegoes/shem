// The mutants of an attach's bound over HTTP (decision 517: `Http.handler` answers "still running" past
// `ATTACH_BOUND`, its invocation running on, and `Http.provider` attaches again until the end), each applied to the
// built code and judged by test/receipt-retention.ts's RR18 (`AttachBound` 300 ms):
// - leave-interrupts: an attach leaving at its bound interrupts its invocation, as a caller going away does
//   (dist/src/shem/internal/forms.js's `goneAway`): the call through Http.provider ends interrupted.
// - no-reattach: `Http.provider` takes "still running" for the end, as before (dist/src/shem/Http.js's `respond`):
//   the call through Http.provider ends with no value.
// - resend-all: attached again, `Http.provider` sends again everything its caller sent, not only what the last
//   request did not pass on (dist/src/shem/Http.js's `streamOf`): the receiving method sums 1 and 2 twice.
// Each runs on a private copy of the package (test/mutant-run.mjs): a control first, unmutated, and a mutant caught
// only when RR18 fails in its own words (`expect`). Run after `npm run build` (npm test does):
// node test/attach-bound-mutants.mjs [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `attach-bound-mutants-${process.pid}`)
const targets = { RR18: { test: "dist/test/receipt-retention.js", check: "RR18", style: "tap" } }
const mutants = [
  { name: "leave-interrupts", target: "RR18", file: "dist/src/shem/internal/forms.js", edits: [["const goneAway = (port, leave) => { if (leave?.leaving === true)\n    port.leave?.();\nelse\n    port.interrupt(); };", "const goneAway = (port, leave) => { port.interrupt(); };"]], expect: "the call through Http.provider, past three bounds" },
  { name: "no-reattach", target: "RR18", file: "dist/src/shem/Http.js", edits: [["return decode.receipt === true ? reattaching(once) : once(undefined);", "return once(undefined);"]], expect: "the call through Http.provider, past three bounds" },
  { name: "resend-all", target: "RR18", file: "dist/src/shem/Http.js", edits: [["sent = sent.slice(running.received);", "sent = sent.slice(0);"]], expect: "what a method that receives was sent, across attaches" }
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "leave-interrupts": ["RR18 over HTTP"],
  "no-reattach": ["RR18 over HTTP"],
  "resend-all": ["RR18 over HTTP"]
}
process.exit(runBatch({ exact: EXACT, title: "attach-bound", root, logDir, folders: ["dist", "bin", "test"], targets, mutants, timeout: 300_000 }))
