// Mutants of the protocol boundary (decision 570), each applied to a private copy of the built provider
// (dist/src/shem-cluster.js; ../../shem/test/mutant-run.mjs), each caught only when its check of
// test/protocol-boundary.ts fails in its own words:
// - `p-unchecked`: a persisted message of another protocol applied, unread as such (PB5: "neither message applied");
// - `sweep-skipped`: the earlier protocol's working records left (PB2: "each working record of the earlier protocol
//   is dropped");
// - `any-format-read`: a snapshot of another format read as this one's (PB4: "refused as Unavailable");
// - `p-required`: the frozen outer shape changed, `p` required (PB1: "a persisted message's outer shape never
//   changes"; every earlier message malformed, which Effect Cluster drops unseen).
// A control runs each check unmutated first; a crash, a timeout or no verdict is a harness error. Self-test: p-required's
// edit judged by PB2, which must pass. `--check`: only that each applies once. Run after `npm run build`:
// node test/protocol-boundary-mutants.mjs [--check] [log dir].
import { readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const JS = "dist/src/shem-cluster.js"
const P_REQUIRED = ["const P_FIELD = Schema.optionalKey(Schema.Number)", "const P_FIELD = Schema.Number"]
const tap = (check) => ({ test: "dist/test/protocol-boundary.js", check, style: "tap" })
const targets = { PB1: tap("PB1-outer-shapes-frozen"), PB2: tap("PB2-boundary-dropped-by-name-state-kept"), PB4: tap("PB4-snapshot-other-format-refused"), PB5: tap("PB5-message-of-earlier-protocol-dropped") }
const mutants = [
  { name: "p-unchecked", target: "PB5", file: JS, edits: [["&& payload.p !== PROTOCOL)", "&& false)"]], expect: "neither message applied: the state unchanged" },
  { name: "sweep-skipped", target: "PB2", file: JS, edits: [["yield* sweepBoundary(store, PROTOCOL)", "void 0"]], expect: "each working record of the earlier protocol is dropped" },
  { name: "any-format-read", target: "PB4", file: JS, edits: [["parsed !== undefined && parsed.v !== SAVED_V", "false"]], expect: "a snapshot of another format refused as Unavailable" },
  { name: "p-required", target: "PB1", file: JS, edits: [P_REQUIRED], expect: "a persisted message's outer shape never changes" },
  // (self-test: `p` required, judged by PB2, which persists no message of the earlier protocol's shape)
  { name: "self-test-wrong-target", target: "PB2", file: JS, edits: [P_REQUIRED], expect: "each working record of the earlier protocol is dropped", selfTest: true }
]
const args = process.argv.slice(2)
// (`--check`: runBatch checks each mutant's edits as a run applies them, ticket 315)
const logDir = args[0] ?? join(tmpdir(), `protocol-boundary-mutants-${process.pid}`)
// (each mutant's exact set of failing checks, as a run of this batch alone printed it: ticket 171, ticket 479)
const exact = {
  "p-unchecked": ["PB5-message-of-earlier-protocol-dropped"],
  "sweep-skipped": ["PB2-boundary-dropped-by-name-state-kept", "PB3-boundary-idempotent"],
  "any-format-read": ["PB4-snapshot-other-format-refused"],
  "p-required": ["PB1-outer-shapes-frozen", "PB5-message-of-earlier-protocol-dropped"]
}
process.exit(runBatch({ title: "protocol-boundary", root, logDir, folders: ["dist", "test"], targets, mutants, exact, timeout: 300_000 }))
