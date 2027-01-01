// The mutants of ticket 465 on Effect Cluster, each applied to the built code (dist/src/shem-cluster.js) and judged by
// test/ticket465.ts in its own words:
// - register-before-identity: a runner registers at once, its identity row not yet written (`whenIdentified` not
//   waited on): T465-1 (judged by its heartbeat's time, a live runner is dropped once it is past the lease).
// - ping-on-failed-read: a health read of the file that fails falls back to a ping, as before, not to the identity
//   last read (`known`): T465-2 (a live runner whose ping also fails is judged dead).
// - known-assumed-alive: a failed read takes the identity last read as alive, its process not looked at: T465-2b (a
//   runner whose process died while reads fail is never judged dead, its shards stalled).
// On a private copy of the package (code/shem/test/mutant-run.mjs): a control first, the checks unmutated. Self-test:
// register-before-identity judged by T465-2 (its runners registered once identified) must be reported not caught.
// Run after `npm run build` (npm test does): node test/ticket465-mutants.mjs [log dir]. Exits 1 when one is not
// caught or does not apply, 2 when the control fails.
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `cluster-ticket465-mutants-${process.pid}`)
const JS = "dist/src/shem-cluster.js"
const test = "dist/test/ticket465.js"
// (each target run alone, `SHEM_T465_ONLY`: the file's other check is no part of its verdict)
const tap = (check) => ({ test, check, style: "tap", env: { SHEM_T465_ONLY: `${check} ` } })
const targets = { identity: tap("T465-1"), health: tap("T465-2"), dead: tap("T465-2b") }
const UNWAITED = [["return Effect.andThen(whenIdentified, Effect.tap(unblocked(inner.register(r, healthy))", "return Effect.andThen(Effect.void, Effect.tap(unblocked(inner.register(r, healthy))"]]
const PINGED = [["const row = known.get(key); return row === undefined ? Effect.succeed(\"unknown\") : lifeOf(identityHere(), key, row, true);", "return Effect.succeed(\"unknown\");"]]
const ASSUMED = [["const row = known.get(key); return row === undefined ? Effect.succeed(\"unknown\") : lifeOf(identityHere(), key, row, true);", "const row = known.get(key); return row === undefined ? Effect.succeed(\"unknown\") : Effect.succeed(\"alive\");"]]
const mutants = [
  { name: "register-before-identity", target: "identity", file: JS, edits: UNWAITED, expect: "a live runner registered before its identity was written" },
  { name: "ping-on-failed-read", target: "health", file: JS, edits: PINGED, expect: "a live runner whose health read failed, and its ping too, was judged dead" },
  { name: "known-assumed-alive", target: "dead", file: JS, edits: ASSUMED, expect: "a runner whose process died while the health read failed was still judged alive" },
  { name: "self-test-wrong-target", target: "health", file: JS, edits: UNWAITED, expect: "a live runner registered before its identity was written", selfTest: true }
]
// (each mutant's exact set of failing checks, ticket 171)
const EXACT = {
  "register-before-identity": ["T465-1 a live runner whose identity is not yet written is never registered, so never dropped by its heartbeat's time; once written it is present however old its heartbeat"],
  "known-assumed-alive": ["T465-2b a runner whose process died while the health read fails is judged dead at once, by the pid and start time its identity names"],
  "ping-on-failed-read": ["T465-2 a live runner whose health read fails and whose ping fails is still alive, by the identity last read of it"]
}
process.exit(runBatch({ exact: EXACT, title: "cluster ticket465", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
