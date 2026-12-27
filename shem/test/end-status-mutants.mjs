// The mutants of an end's HTTP status (src/shem/internal/end-status.ts, decision 635, and decision 636's defect): each
// is applied to the built code (dist/src/shem/internal/end-status.js, or the file named), test/end-parity.ts (or the
// test named) run against it, and the check named must fail (its `ok - ` line missing, the file exiting
// non-zero); the file is put back whatever happens.
// - passed-on-exhausted-503: an `Exhausted` answered 503 whether or not its call ran, as before decision 635 (a call
//   that passed one on had run): caught by EP1 (`Exhausted via callee`).
// - notstarted-500: a `NotStarted` answered 500, as memory, Cloudflare and Cluster did before decision 635: caught by
//   EP2 (`NotStarted direct ran:false`).
// - defect-500: a function's implementation called in its caller's process ends as it came, not as over the wire
//   (`Fn.implement`'s `call` without `asOverTheWire`, dist/src/shem/internal/launch.js): a defect answered 500, as
//   memory and Cluster did before decision 636: caught by EP1 (`defect, its call interrupted`).
// - defect-as-it-came-policy: a function's crash in its caller's process is reported in bare Cause text, as it came
//   (`asOverTheWire`'s report, dist/src/shem/internal/execute.js), not in `defectReport`'s wording (decision 391):
//   caught by TRY2 (each crash logged by the host on stderr, in that wording). (Before ticket 118's F1 it was
//   defect-500's edit judged by properties/policy; one edit is one mutant, so it now breaks the report's wording.)
// - defect-unlogged: a defect so ended is not reported to the host (`asOverTheWire` without its report): caught by
//   EP4.
// - try-ignores-interrupt: shem try takes an interruption it did not ask for as no finding (dist/src/shem/cli/try.js),
//   so a crash, which ends its call interrupted, goes unreported: caught by test/cli-try.ts's TRY2.
// - mcp-logs-stdout: the logger shem gives its commands writes to stdout (dist/src/shem/cli/errors.js), as Effect's
//   default does: under shem mcp a crash's log is a line on the protocol's stdout: caught by test/cli-mcp.ts's MCP14.
// - actor-own-crash-text: an actor's handler's crash keeps a text of its own (`<id>: a handler crashed: ...`,
//   dist/src/shem/internal/host.js), not the one report a function's crash makes: shem check would compare it, and
//   try's stderr would not carry the report: caught by test/cli-try.ts's TRY6.
// - refused-result-bare-report: a result its Schema refuses is reported in the encode failure's own words
//   (dist/src/shem/internal/launch.js, `Fn.implement`'s call in its caller's process, the path try's call takes since
//   F1's table runs `direct`), not in `defectReport`'s, the one a crash's report has (decision 391; ticket 118's F1,
//   which made it a crash, decision 636: before, a 500 the handler answered): caught by TRY13. (`executeCall`'s own
//   encode check, dist/src/shem/internal/execute.js, runs only where a provider calls an implementation over the wire;
//   F2 judges its bare-report mutant by Cluster's FT10.)
// - unavailable-as-finding: try counts an Unavailable as a finding (dist/src/shem/cli/try.js: exit 1): caught by
//   test/cli-try.ts's TRY14 (an Unavailable passed on, on memory).
// - classify-by-status: try reads an end by its status alone, every 500 a defect and a 503 no Shem answer, never by
//   its body's `unavailable`: caught by TRY15 (over the wire, run alone: SHEM_TRY_ONLY).
// - check-seed-unshared: shem check runs a try given no --seed as given (dist/src/shem/cli/check.js), so each provider
//   picks its own seed and the reports never agree: caught by test/cli-check.ts's CHECK13 (run alone: SHEM_CHECK_ONLY).
// - ran-always-false: try's list of unavailable calls says `ran: false` for every call, so the report stays valid
//   against its Schema: caught by TRY15, whose passed-on 500 ran. (A missing `ran` is already refused by output-schema
//   conformance, which every check of the file asserts first: `ran` is required.)
// - normalize-drops-all: shem check compares no stderr line at all (dist/src/shem/cli/check.js), not only a crash's log:
//   caught by test/cli-check.ts's CHECK12.
// CHECK12, CHECK13 and MCP14 run alone (SHEM_CHECK_ONLY, SHEM_MCP_ONLY): their mutants break earlier checks of their files
// too, and the check named for a defect, not whichever comes first, judges it.
// Each runs on a private copy of the package (test/mutant-run.mjs): a control first, every target unmutated, and a
// mutant caught only when its check fails in its own words (`expect`); a crash, a timeout or no verdict is a harness
// error. Self-test: notstarted-500's edit, judged by EP1 (whose Unavailable rows are passed on, ran true), must leave
// EP1 passing and be reported not caught.
// Run after `npm run build` (npm test does): node test/end-status-mutants.mjs [log dir]. Prints `ok - ...` or
// `not ok - ...`; exits 1 when one is not caught or does not apply, 2 when the control fails.
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `end-status-mutants-${process.pid}`)
const mapping = "dist/src/shem/internal/end-status.js"
const RAN_FALSE = "end.unavailable !== undefined && end.unavailable.ran === false"
const targets = {
  EP1: { test: "dist/test/end-parity.js", check: "EP1", style: "tap" },
  EP2: { test: "dist/test/end-parity.js", check: "EP2", style: "tap" },
  EP4: { test: "dist/test/end-parity.js", check: "EP4", style: "tap" },
  TRY2: { test: "dist/test/cli-try.js", check: "TRY2", style: "seq" },
  TRY6: { test: "dist/test/cli-try.js", check: "TRY6", style: "seq" },
  TRY13: { test: "dist/test/cli-try.js", check: "TRY13", style: "seq" },
  TRY14: { test: "dist/test/cli-try.js", check: "TRY14", style: "seq" },
  TRY15: { test: "dist/test/cli-try.js", check: "TRY15", style: "seq", env: { SHEM_TRY_ONLY: "TRY15" } },
  CHECK12: { test: "dist/test/cli-check.js", check: "CHECK12", style: "seq", env: { SHEM_CHECK_ONLY: "CHECK12" } },
  CHECK13: { test: "dist/test/cli-check.js", check: "CHECK13", style: "seq", env: { SHEM_CHECK_ONLY: "CHECK13" } },
  MCP14: { test: "dist/test/cli-mcp.js", check: "MCP14", style: "seq", env: { SHEM_MCP_ONLY: "MCP14" } }
}
const CHECK_FROM = ".filter((l) => !isCrashLog(l))"
const mutants = [
  { name: "passed-on-exhausted-503", target: "EP1", file: mapping, edits: [[RAN_FALSE, "end.unavailable !== undefined && (end.unavailable.ran === false || retryAfterOf(end.unavailable) !== undefined)"]], expect: "Exhausted via callee: status 503, not 500" },
  { name: "notstarted-500", target: "EP2", file: mapping, edits: [[RAN_FALSE, `${RAN_FALSE} && end.unavailable.reason._tag !== "NotStarted"`]], expect: "NotStarted direct ran:false: status 500, not 503" },
  { name: "defect-unlogged", target: "EP4", file: "dist/src/shem/internal/execute.js", edits: [["if (crashed === undefined)\n            return end;", "if (true)\n            return end;"]], expect: "the host logged" },
  { name: "defect-500", target: "EP1", file: "dist/src/shem/internal/launch.js", edits: [["return asOverTheWire(String(f.name), checked, ", "return checked; asOverTheWire(String(f.name), checked, "]], expect: "defect, its call interrupted: status 500, not 409" },
  { name: "defect-as-it-came-policy", target: "TRY2", file: "dist/src/shem/internal/execute.js", edits: [["const said = defectReport(name, crashed);", "const said = ((n, d) => d)(name, crashed);"]], expect: "each crash logged by the host on stderr" },
  { name: "try-ignores-interrupt", target: "TRY2", file: "dist/src/shem/cli/try.js", edits: [[' && end._tag !== "Interrupted")', ")"]], expect: "a crash is a finding: exit 0" },
  { name: "actor-own-crash-text", target: "TRY6", file: "dist/src/shem/internal/host.js", edits: [["this.transport.defect(defectReport(`${showId(this.id)} ${turnMethodOf(input)}`, ", "this.transport.defect(((n, d) => `${showId(this.id)}: a handler crashed: ${d}`)(`${showId(this.id)} ${turnMethodOf(input)}`, "]], expect: "the actor's crashes, the host's log on stderr" },
  { name: "refused-result-bare-report", target: "TRY13", file: "dist/src/shem/internal/launch.js", edits: [["report(defectReport(String(f.name), `${what} does not encode", "report(((n, d) => d)(String(f.name), `${what} does not encode"]], expect: "each refused result reported by the host on stderr, as a crash is" },
  { name: "unavailable-as-finding", target: "TRY14", file: "dist/src/shem/cli/try.js", edits: [["report.findings > 0 ? 1 :", "report.findings + report.unavailable > 0 ? 1 :"]], expect: "an Unavailable is no finding: exit 1, not 0" },
  { name: "classify-by-status", target: "TRY15", file: "dist/src/shem/cli/try.js", edits: [["const gone = r.status === 500 || r.status === 503 ? unavailableOf(body) : undefined;", "const gone = undefined;"], ["unavailableOf(o) !== undefined ? { _tag: \"Unavailable\"", "false ? { _tag: \"Unavailable\""]], expect: "a 503 carrying unavailable: listed, the run going on" },
  { name: "ran-always-false", target: "TRY15", file: "dist/src/shem/cli/try.js", edits: [["...end.unavailable })", "...end.unavailable, ran: false })"]], expect: "each unavailable call keeps its reason, ran and via" },
  { name: "check-seed-unshared", target: "CHECK13", file: "dist/src/shem/cli/check.js", edits: [["command[0] !== \"try\" ||", "true ||"]], expect: "check -- try without --seed: one seed for every provider" },
  { name: "normalize-drops-all", target: "CHECK12", file: "dist/src/shem/cli/check.js", edits: [[CHECK_FROM, ".filter((l) => false)"]], expect: "any other stderr line is compared" },
  { name: "mcp-logs-stdout", target: "MCP14", file: "dist/src/shem/cli/errors.js", edits: [['console.error(lineOf(json, "note", `${logLevel', 'console.log(lineOf(json, "note", `${logLevel']], expect: "stdout: a JSON-RPC message" },
  // (self-test: notstarted-500's edit, in end-status.js, which EP1's run loads, judged by EP1: EP1's rows of an
  // Unavailable are the passed-on ones, ran true, which the edit leaves alone, so EP1 must pass)
  { name: "self-test-wrong-target", target: "EP1", file: mapping, edits: [[RAN_FALSE, `${RAN_FALSE} && end.unavailable.reason._tag !== "NotStarted"`]], expect: "Exhausted via callee", selfTest: true }
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "actor-own-crash-text": ["TRY10 an application that does not start, or a --url that stops answering part way, exits 3 (the partial report on stdout); 401 exits 4", "TRY11 fresh actors left on a persistent store or deployment are counted on stderr", "TRY12 shem try --help matches the sketch", "TRY13 a function whose result its Schema refuses is a crash's finding (its call interrupted, the crash reported on stderr, decision 636), each with its repeat line; a result that encodes is none", "TRY14 an Unavailable a function passes on (on memory, a 500 carrying unavailable, ran", "TRY15 over the wire an Unavailable is read by its body", "TRY16 crashes beside Unavailables", "TRY6 a call past --timeout is stopped and is a finding; a 400 to a generated argument is refused and is a finding; an interruption try did not ask for (an actor's crash) is counted and is a finding, the crash on stderr", "TRY7 a streaming target is read to its end or to --max-elements, then stopped, and that is no finding", "TRY8 --json prints one object", "TRY9 refusals exit 2"],
  "check-seed-unshared": ["CHECK13 check -- try without --seed"],
  "classify-by-status": ["TRY15 over the wire an Unavailable is read by its body"],
  "defect-500": ["EP1 each end a user's code ends with is answered its table status over HTTP (memory), a defect 409, its call interrupted", "EP4 a function's defect, called in its caller's process, is logged on the host once and its call ends interrupted"],
  "defect-as-it-came-policy": ["TRY10 an application that does not start, or a --url that stops answering part way, exits 3 (the partial report on stdout); 401 exits 4", "TRY11 fresh actors left on a persistent store or deployment are counted on stderr", "TRY12 shem try --help matches the sketch", "TRY13 a function whose result its Schema refuses is a crash's finding (its call interrupted, the crash reported on stderr, decision 636), each with its repeat line; a result that encodes is none", "TRY14 an Unavailable a function passes on (on memory, a 500 carrying unavailable, ran", "TRY15 over the wire an Unavailable is read by its body", "TRY16 crashes beside Unavailables", "TRY2 a function that crashes on one union member (its call interrupted, decision 636", "TRY3 the same --seed gives the same arguments in the same order (and the same report); without --seed a fresh seed is printed, in text and --json", "TRY4 with --count below the number of shape classes, the classes not reached are named on stderr", "TRY5 try <actor> <method> creates one actor per case with a generated constructor argument; try <actor> <key> <method> calls one actor, in order", "TRY6 a call past --timeout is stopped and is a finding; a 400 to a generated argument is refused and is a finding; an interruption try did not ask for (an actor's crash) is counted and is a finding, the crash on stderr", "TRY7 a streaming target is read to its end or to --max-elements, then stopped, and that is no finding", "TRY8 --json prints one object", "TRY9 refusals exit 2"],
  "defect-unlogged": ["EP4 a function's defect, called in its caller's process, is logged on the host once and its call ends interrupted"],
  "mcp-logs-stdout": ["MCP14 under shem mcp an actor's handler that throws and a function that dies each answer 409 interrupted, their defects logged as shem"],
  "normalize-drops-all": ["CHECK12 a crashed implementation's log line (decision 636's report, text or --json) or an actor handler's (the same report) is shown and not compared; any other stderr line, and stdout, still differ"],
  "notstarted-500": ["EP2 each Unavailable the provider meets itself is answered its table status over HTTP"],
  "passed-on-exhausted-503": ["EP1 each end a user's code ends with is answered its table status over HTTP (memory), a defect 409, its call interrupted", "EP2 each Unavailable the provider meets itself is answered its table status over HTTP"],
  "ran-always-false": ["TRY15 over the wire an Unavailable is read by its body"],
  "refused-result-bare-report": ["TRY13 a function whose result its Schema refuses is a crash's finding (its call interrupted, the crash reported on stderr, decision 636), each with its repeat line; a result that encodes is none", "TRY14 an Unavailable a function passes on (on memory, a 500 carrying unavailable, ran", "TRY15 over the wire an Unavailable is read by its body", "TRY16 crashes beside Unavailables"],
  "try-ignores-interrupt": ["TRY10 an application that does not start, or a --url that stops answering part way, exits 3 (the partial report on stdout); 401 exits 4", "TRY11 fresh actors left on a persistent store or deployment are counted on stderr", "TRY12 shem try --help matches the sketch", "TRY13 a function whose result its Schema refuses is a crash's finding (its call interrupted, the crash reported on stderr, decision 636), each with its repeat line; a result that encodes is none", "TRY14 an Unavailable a function passes on (on memory, a 500 carrying unavailable, ran", "TRY15 over the wire an Unavailable is read by its body", "TRY16 crashes beside Unavailables", "TRY2 a function that crashes on one union member (its call interrupted, decision 636", "TRY3 the same --seed gives the same arguments in the same order (and the same report); without --seed a fresh seed is printed, in text and --json", "TRY4 with --count below the number of shape classes, the classes not reached are named on stderr", "TRY5 try <actor> <method> creates one actor per case with a generated constructor argument; try <actor> <key> <method> calls one actor, in order", "TRY6 a call past --timeout is stopped and is a finding; a 400 to a generated argument is refused and is a finding; an interruption try did not ask for (an actor's crash) is counted and is a finding, the crash on stderr", "TRY7 a streaming target is read to its end or to --max-elements, then stopped, and that is no finding", "TRY8 --json prints one object", "TRY9 refusals exit 2"],
  "unavailable-as-finding": ["TRY14 an Unavailable a function passes on (on memory, a 500 carrying unavailable, ran", "TRY15 over the wire an Unavailable is read by its body", "TRY16 crashes beside Unavailables"]
}
process.exit(runBatch({ exact: EXACT, title: "end-status", root, logDir, folders: ["dist", "bin", "test"], targets, mutants, timeout: 300_000 }))
