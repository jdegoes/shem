// Mutants of `shem events`' scope, each caught by cli-events EV3 (ticket 630: its followers end by their count of
// lines, not a window, so a line let through is printed within the count):
// - type-unsent: the actor not sent when no key is given (dist/src/shem/cli/events.js): `events counter` prints the
//   ticker's lines.
// - key-unsent: the key never sent: `events counter <key>` prints counter 0's lines.
// - actor-unsent: the actor never sent: the server refuses `events counter <key>`, a key without its actor.
// On a private copy of the package (test/mutant-run.mjs): a control first, unmutated; a crash, a timeout or no verdict
// is a harness error. cli-events ends at its first failure (`seq`): each set is EV3 and every check after it.
// Run after `npm run build` (npm test does): node test/cli-events-scope-mutants.mjs [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `cli-events-scope-mutants-${process.pid}`)
const test = "dist/test/cli-events.js"
const targets = { ev3: { test, check: "EV3", style: "seq" } }
const file = "dist/src/shem/cli/events.js"
const ACTOR = "...(actor === undefined ? [] : [[\"actor\", actor]])"
const KEY = "...(key === undefined ? [] : [[\"key\", key]])"
const mutants = [
  { name: "type-unsent", target: "ev3", file, edits: [[ACTOR, '...(actor === undefined || key === undefined ? [] : [["actor", actor]])']], expect: "events counter printed another type's lines" },
  { name: "key-unsent", target: "ev3", file, edits: [[KEY, "...[]"]], expect: "events counter <key> printed another actor's lines" },
  { name: "actor-unsent", target: "ev3", file, edits: [[ACTOR, "...[]"]], expect: "key needs its actor" }
]
// (each mutant's exact set of failing checks: test/mutant-run.mjs, ticket 171; a `seq` file ends at its first failure)
const CHECKS = [
  "EV1 over serve, a call to counter's next prints an invoke line (method next, its handle), then that handle's end line (end result); nothing delivered before the command started",
  "EV2 a streaming call prints its element lines between its invoke and end, in order",
  "EV3 <actor> prints only that type's lines, <actor> <key> only that actor's",
  "EV4 --limit 2 exits 0 after two lines; --for 1s exits 0 after a second with whatever came; | head -1 exits without an error",
  "EV5 Ctrl-C exits 130; the server going away mid-stream (killed, or stopped) exits 3 with a shem",
  "EV7 in process on memory the command exits 5 naming shem serve (Unsupported on stderr); on SQLite a timer due in the store fires while it runs and its wires are printed",
  "EV8 GET /?events is 403 (inspection is not enabled) without a verifier, 401 when it refuses, 200 NDJSON (no-store) when it accepts, with what is delivered after the request and nothing before; 404 an unknown actor, 400 a bad key, a key without its actor and fn; the command exits 4 on 403 and 401",
  "EV9 a router's 501 (unsupported events, instead naming --wrangler or --golem) or a Shem 405 exits 5, its body and a shem",
  "EV12 fn/greet, an unknown actor, a key that does not decode, --for x, --limit 0, --wrangler with --url or --golem, --golem without a key, a third word and words after -- without --golem each exit 2",
  "EV10 --wrangler runs wrangler tail <worker> --format json and prints the Shem event lines its documents carry, in the same shape, scoped; its failure exits 3 with Wrangler's stderr and a shem",
  "EV11 --golem <actor> <key> follows that actor's agent's oplog",
  "EV13 shem events --help prints its help on stdout and exits 0; an event log line is read back from a platform's line or JSON document, split anywhere"
]
const FROM_EV3 = CHECKS.slice(2)
const EXACT = { "type-unsent": FROM_EV3, "key-unsent": FROM_EV3, "actor-unsent": FROM_EV3 }
process.exit(runBatch({ exact: EXACT, title: "cli-events-scope", root, logDir, folders: ["dist", "test", "bin"], targets, mutants, timeout: 400_000 }))
