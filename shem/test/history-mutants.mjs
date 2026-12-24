// The mutants of the oplog reader's envelope decoding (src/shem/internal/history.ts, decision 573): each is applied to
// the built reader (dist/src/shem/internal/history.js), test/cli-history.ts run against it, and the check named must
// fail (its `ok - ` line missing, the file exiting non-zero); the reader is put back whatever happens.
// - history-envelope-undecoded: a method's input read as its first argument, the wire, as before the envelope: caught
//   by HI5 (`shem history --golem` reads each call's input).
// - history-protocol-misread: a body of protocol 4 read as protocol 5's (the reader's own): caught by HI13.
// - calls-unread-skipped: a queued call of a protocol the reader does not know left out of the listing: caught by HI14.
// - calls-omitted-skipped: a queued call whose body Golem left out (G59) left out of the listing: caught by HI15.
// - control-wires-unlisted: GOLEM_CONTROL_WIRES empty, Shem's own wake-ups read as no wire (unread): caught by HI16.
// - control-later-dropped: a `~later` sent read without the wire it carries: caught by HI16.
// - calls-control-listed: a queued wake-up listed as a call (it is then unread, of no wire): caught by HI16.
// Each runs on a private copy of the package (test/mutant-run.mjs): a control first, every target unmutated, and a
// mutant caught only when its check fails in its own words (`expect`); a crash, a timeout or no verdict is a harness
// error. Self-test: control-wires-unlisted's edit, judged by HI5 (a counter's oplog, no control wire), must leave HI5
// passing and be reported not caught.
// Run after `npm run build` (npm test does): node test/history-mutants.mjs [log dir]. Prints `ok - ...` or
// `not ok - ...`; exits 1 when one is not caught or does not apply, 2 when the control fails.
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `history-mutants-${process.pid}`)
const reader = "dist/src/shem/internal/history.js"
const seq = (check) => ({ test: "dist/test/cli-history.js", check, style: "seq" })
const targets = { HI5: seq("HI5"), HI13: seq("HI13"), HI14: seq("HI14"), HI15: seq("HI15"), HI16: seq("HI16") }
const CONTROL_WIRES = ['5: ["~cancelBy", "~closed", "~later", "~receipts", "~room", "~tick", "~watch"]', "5: []"]
const mutants = [
  { name: "history-envelope-undecoded", target: "HI5", file: reader, edits: [["const o = opened(args);", "const o = { body: { wire: Array.isArray(args) ? args[0] : undefined, value: Array.isArray(args) ? args[0] : undefined }, p: 5 };"]], expect: "each call's input, in order" },
  { name: "calls-unread-skipped", target: "HI14", file: reader, edits: [["return [unreadCall({ agent, actor, ...(key === undefined ? {} : { key }) }, q.golemKey ?? \"\", q.unread,", "return []; if (false) return [unreadCall({ agent, actor, ...(key === undefined ? {} : { key }) }, q.golemKey ?? \"\", q.unread,"]], expect: "the protocol-4 call listed by its agent" },
  { name: "calls-omitted-skipped", target: "HI15", file: reader, edits: [["return kept.has(q) ? [unreadCall(", "return false && kept.has(q) ? [unreadCall("]], expect: "each listed, by its oplog index, unread" },
  { name: "control-wires-unlisted", target: "HI16", file: reader, edits: [CONTROL_WIRES], expect: "a history: no turn and no wire sent for a control wire" },
  { name: "control-later-dropped", target: "HI16", file: reader, edits: [["{ control: o.t, later: o.wire }", "{ control: o.t }"]], expect: "a ~later's wire sent as the wire it carries" },
  { name: "calls-control-listed", target: "HI16", file: reader, edits: [['if ("control" in q)\n            return [];', 'if ("control" in q)\n            return [unreadCall({ agent, actor }, q.golemKey ?? "", q.control, when)];']], expect: "GET /?calls lists no wake-up" },
  { name: "history-protocol-misread", target: "HI13", file: reader, edits: [["if (GOLEM_WIRE_FIELDS[e.value.p] === undefined)", "if (GOLEM_WIRE_FIELDS[e.value.p] === undefined && false)"], ["{ body: body, p: e.value.p }", "{ body: body, p: GOLEM_WIRE_FIELDS[e.value.p] === undefined ? 5 : e.value.p }"]], expect: "a protocol-4 deliver and a protocol-4 finish" },
  // (self-test: the control wires unlisted, judged by HI5, whose oplog has none)
  { name: "self-test-wrong-target", target: "HI5", file: reader, edits: [CONTROL_WIRES], expect: "each call's input, in order", selfTest: true }
]
process.exit(runBatch({ title: "history", root, logDir, folders: ["dist", "bin", "test"], targets, mutants, timeout: 300_000 }))
