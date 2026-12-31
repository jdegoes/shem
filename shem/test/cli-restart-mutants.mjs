// The mutants of RESTART2's gate (ticket 300), each judged by test/cli-restart.ts (built, dist/test/cli-restart.js) in
// its own words:
// - gate-opened-first: the call's gate (`$SHEM_RESTART_DB.hold-b`) opened before the crash, and the crash sent only
//   once the call has ended (the landing verdict's failure: a 2500 ms nap ended before the crash landed): the call
//   ends 0, and RESTART2 says "the call in flight: exit 0".
// On a private copy of the package (test/mutant-run.mjs): a control first, the checks unmutated; a crash, a timeout or
// no verdict is a harness error. Self-test: a message of RESTART10's, which no RESTART2 assertion says, changed: it
// must leave RESTART2 passing and be reported not caught. No exact set is on record: the landing that runs this batch
// pastes the one it prints.
// Run after `npm run build` (npm test does): node test/cli-restart-mutants.mjs [log dir]. Exits 1 when one is not
// caught or does not apply, 2 when the control fails.
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `cli-restart-mutants-${process.pid}`)
const file = "dist/test/cli-restart.js"
const targets = {
  restart2: { test: file, check: "RESTART2", style: "seq" }
}
const crash = `    restarted(await shem(["restart", "--crash", "--url", a.url]), true, "restart --crash mid-call");\n`
const mutants = [
  { name: "gate-opened-first", target: "restart2", file, edits: [[crash, `    rmSync(held);\n    await inFlight;\n${crash}`]], expect: "the call in flight: exit 0" },
  { name: "self-test-wrong-check", target: "restart2", file, edits: [['"shem --help lists restart"', '"shem --help lists the restart command"']], expect: "the call in flight: exit 0", selfTest: true }
]
// (each mutant's exact set of failing checks, as a run of this batch's target printed it: test/mutant-run.mjs, ticket
// 171; none on record yet, so its verdict is "recorded, not exact")
const EXACT = {
  "gate-opened-first": ["RESTART10 restart --help prints its flags; shem --help lists restart", "RESTART11 one actor behind serve on golem-local", "RESTART12 with no version serving, the switcher answers 503, an Unavailable NotStarted that did not run (ran false) naming the actor or function the path addresses, else Shem's version switcher; the restart route's failure the same", "RESTART2 a shem call in flight during restart --crash exits 3 with its idempotency key on stderr; its work completes once after the restart, its gate opened", "RESTART3 without --crash the application's finalizers run (its Layer's release noted); with --crash they do not", "RESTART4 after restarts the port and URL are the same and the ports file is not rewritten; restart returns once the new application answers; --dry-run restarts nothing", "RESTART5 a new application that fails to start", "RESTART6 the one-actor form on sqlite exits 2 naming the whole-application form; serve on memory exits 2; a key that is not a key, or one word, exits 2", "RESTART7 restart without --url exits 2; against a deployment's router (Http.handler) exits 2 with the not-a-shem-serve line; against nothing listening, 3", "RESTART8 under shem dev, restart --crash keeps the port and ports file, and a submitted call's receipt attaches to its end", "RESTART9 Golem"]
}
process.exit(runBatch({ exact: EXACT, title: "cli-restart", root, logDir, folders: ["dist", "bin", "test"], targets, mutants, timeout: 300_000 }))
