// The mutants of the callee's table of calls by key in `ActorHost` (decision 780, ticket 118), each applied to the
// built code (dist/src/shem/internal/host.js) and judged by test/call-table-host.ts:
// - unrecorded: an ended call is not recorded in the table: CT1's resend runs again.
// - unscoped: the table's key leaves out the scope: CT2's second caller hears the first's end.
// - all-keyed: every invoke is one per key, an implementation's own key's too: CT3's second call hears the first's end.
// - no-watermark: the table is looked in with no first send: CT4's evicted resend runs again.
// - snapshot-drops-table: the snapshot leaves out the table: CT5's restored host runs the resend again.
// - elements-dropped: a stream's elements are not kept with its end: CT6's replay hears no element.
// - end-bytes-ignored: an end over `endBytes` is kept whole: CT6's large stream is replayed, not `Unconfirmed`.
// - attach-runs: a duplicate of a running call runs: CT7 counts two watches.
// - requests-unscoped: an actor's requests are not one per key: CT8 finds no scope.
// - resend-resent-now: a resend sends now as its first send: CT8's resend carries another.
// - implementation-key-scoped: a multi-turn method's request under an implementation's own key (its invocation's
//   key) is one per key: CT9 finds it scoped.
// - implementation-turn-key-scoped: a one-turn method's request under an implementation's own key (its turn's key) is
//   one per key: CT9 finds it scoped.
// - request-key-without-method: a request's key derives from its invocation's key without its method, one-turn and
//   multi-turn (ticket 166's old derivation): test/request-keys-methods.ts's RK1 hears a's answer for b's request.
// Each runs on a private copy of the package (test/mutant-run.mjs): a control first, unmutated, and a mutant caught
// only when its check fails in its own words (`expect`). Self-test: a mutant of the attached-retry re-send branch,
// which no CT check reaches, must be reported not caught.
// Run after `npm run build` (npm test does): node test/call-table-host-mutants.mjs [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `call-table-host-mutants-${process.pid}`)
const test = "dist/test/call-table-host.js"
const t = (check) => ({ test, check, style: "tap" })
const targets = { rk1: { test: "dist/test/request-keys-methods.js", check: "RK1", style: "tap" }, ct1: t("CT1"), ct2: t("CT2"), ct3: t("CT3"), ct4: t("CT4"), ct5: t("CT5"), ct6: t("CT6"), ct7: t("CT7"), ct8: t("CT8"), ct9: t("CT9") }
const HOST = "dist/src/shem/internal/host.js"
const m = (name, target, from, to, expect, selfTest = false) => ({ name, target, file: HOST, edits: [[from, to]], expect, ...(selfTest ? { selfTest } : {}) })
const mutants = [
  m("unrecorded", "ct1", "this.table = record(this.table, bounds, rk, r.sent, keptOf(bounds, end));", "void end;", "the resend by its handle: the kept end"),
  m("unscoped", "ct2", "JSON.stringify(scope === \"\" ? [method, key] : [method, key, scope])", "JSON.stringify([method, key])", "two scopes and a given key: three calls"),
  m("all-keyed", "ct3", "const scope = wire.scope;", "const scope = wire.scope ?? \"\";", "an implementation's own key: each call runs"),
  m("no-watermark", "ct4", "this.retried(wire, rk, wire.sent ?? Number.POSITIVE_INFINITY)", "this.retried(wire, rk, Number.POSITIVE_INFINITY)", "the evicted key's resend"),
  m("snapshot-drops-table", "ct5", "...(this.table.entries.length > 0 || this.table.watermark !== undefined ? { table: this.table } : {})", "...({})", "restored: the kept end, one run"),
  m("elements-dropped", "ct6", "JSON.stringify({ elements: r.elements, exit, count })", "JSON.stringify({ elements: [], exit, count })", "with endBytes 65536"),
  m("end-bytes-ignored", "ct6", "keptOf(bounds, end)", "({ tag: \"end\", end })", "with endBytes 8"),
  m("attach-runs", "ct7", "            if (r.handle === handle)\n                return false;\n", "            return false;\n", "attached: one watch open, both hear its end"),
  m("requests-unscoped", "ct8", "once && !core(o.request) ? { scope:", "false ? { scope:", "scoped by its caller"),
  m("resend-resent-now", "ct8", "sent: o.sent ?? this.transport.now()", "sent: this.transport.now()", "the resend: the same key, scope and first send"),
  m("implementation-key-scoped", "ct9", "return [derive(ikey, path[0], \"request\", n), [], i.kept !== undefined];", "return [derive(ikey, path[0], \"request\", n), [], true];", "multi-turn: neither is one per key"),
  m("implementation-turn-key-scoped", "ct9", "[`turn:${turn}`], turnOnce]", "[`turn:${turn}`], true]", "one-turn: neither is one per key"),
  { name: "request-key-without-method", target: "rk1", file: HOST, edits: [["[derive(turnKey, turnMethod, \"turn\", nth++), [`turn:${turn}`], turnOnce]", "[derive(turnKey, \"turn\", nth++), [`turn:${turn}`], turnOnce]"], ["return [derive(ikey, path[0], \"request\", n), [], i.kept !== undefined];", "return [derive(ikey, \"request\", n), [], i.kept !== undefined];"]], expect: "samekey ran each request" },
  m("self-test-retry-resend", "ct1", "            if (r.attached.some((a) => a.handle === handle))\n                return true; // a retry re-sent\n", "", "the resend by its handle: the kept end", true)
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "all-keyed": ["CT3 an invoke with no scope (an implementation's own key) runs every time", "CT9 a request under an implementation's own key is not one per key"],
  "attach-runs": ["CT7 a duplicate while the call runs attaches to it"],
  "elements-dropped": ["CT6 a stream's elements are kept with its end and replayed; one over endBytes is Unconfirmed"],
  "end-bytes-ignored": ["CT6 a stream's elements are kept with its end and replayed; one over endBytes is Unconfirmed"],
  "implementation-key-scoped": ["CT9 a request under an implementation's own key is not one per key"],
  "implementation-turn-key-scoped": ["CT9 a request under an implementation's own key is not one per key"],
  "no-watermark": ["CT4 evicted"],
  "request-key-without-method": ["RK1 one-turn methods invoked with one given key make requests of their own keys, each run", "RK2 multi-turn methods invoked with one given key make requests of their own keys, each run"],
  "requests-unscoped": ["CT8 an actor's request is one per key, scoped by its caller, its first send kept and sent again with every resend", "CT9 a request under an implementation's own key is not one per key"],
  "resend-resent-now": ["CT8 an actor's request is one per key, scoped by its caller, its first send kept and sent again with every resend"],
  "snapshot-drops-table": ["CT5 the table survives the snapshot"],
  "unrecorded": ["CT1 a resend after the end hears the kept end and runs nothing, by its handle or another's", "CT2 the scope is part of the key", "CT4 evicted", "CT5 the table survives the snapshot", "CT6 a stream's elements are kept with its end and replayed; one over endBytes is Unconfirmed"],
  "unscoped": ["CT2 the scope is part of the key"]
}
process.exit(runBatch({ exact: EXACT, title: "call-table-host", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
