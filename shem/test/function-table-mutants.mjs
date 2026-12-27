// The mutants of a function's table of calls by key in `LocalSystem` (decision 815, ticket 118), each applied to the
// built code (dist/src/shem/internal/local.js) and judged by test/function-table.ts:
// - end-unrecorded: an ended call is recorded as it was not: FT2a's resend after a restart runs again.
// - record-after-send: the end goes to its callers before its table's record is written: FT7 finds the caller's
//   write first, and the record lost with the crash.
// - run-while-running: a duplicate of a running call does not attach to it: FT1's duplicate runs again.
// - no-watermark: the table is looked in with no first send: FT3's evicted resend runs again.
// - unsafe-start-unrecorded: the start of a call unsafe to repeat is not recorded: FT4's unsafe call runs again.
// - started-read-as-new: a recorded start is read as no record: FT4's unsafe call runs again.
// - function-key-unscoped: the table's key and shard leave out the calling scope: FT6's second caller attaches to the
//   first's call.
// - elements-dropped: a stream's elements are not kept with its end: FT5's duplicate hears no element.
// - resend-despite-refusal: a numbered resend goes although the store refused its count of runs (ticket 170): FT8's
//   call runs again while the store refuses.
// - end-refusal-ignored: an end whose record the store refused is sent as it was: FT9's caller hears the end, not
//   Unconfirmed.
// - interrupted-end-unrecorded: an end that is an interruption (a crash's, a result its Schema refuses) is not
//   recorded: FT10's duplicate runs again.
// - caller-left-recorded: a run whose every caller went away is recorded as an interrupted end: FT11's same key
//   hears the interruption, not a run.
// Each runs on a private copy of the package (test/mutant-run.mjs): a control first, unmutated, and a mutant caught
// only when its check fails in its own words (`expect`). Self-test: a mutant of the branch that undoes a refused
// start's record, which no FT check reaches, must be reported not caught.
// Run after `npm run build` (npm test does): node test/function-table-mutants.mjs [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "./mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const logDir = process.argv[2] ?? join(tmpdir(), `function-table-mutants-${process.pid}`)
const test = "dist/test/function-table.js"
const t = (check) => ({ test, check, style: "tap" })
const targets = { ft1: t("FT1"), ft2a: t("FT2a"), ft3: t("FT3"), ft4: t("FT4"), ft5: t("FT5"), ft6: t("FT6"), ft7: t("FT7"), ft8: t("FT8"), ft9: t("FT9"), ft10: t("FT10"), ft11: t("FT11") }
const LOCAL = "dist/src/shem/internal/local.js"
const m = (name, target, from, to, expect, selfTest = false) => ({ name, target, file: LOCAL, edits: [[from, to]], expect, ...(selfTest ? { selfTest } : {}) })
const mutants = [
  m("end-unrecorded", "ft2a", "this.keepShard(r.shard, record(this.fnShard(r.shard), bounds, r.rk, r.sent, k), r.name, (ok) => {",
    "this.keepShard(r.shard, this.fnShard(r.shard), r.name, (ok) => {", "the resend heard the kept end"),
  m("record-after-send", "ft7", "this.keepShard(r.shard, record(this.fnShard(r.shard), bounds, r.rk, r.sent, k), r.name, (ok) => {",
    "((then) => { then(true); this.keepShard(r.shard, record(this.fnShard(r.shard), bounds, r.rk, r.sent, k), r.name, () => { }); })((ok) => {",
    "the first write after the run's end is its table's"),
  m("run-while-running", "ft1", "const running = this.fnRuns.get(rk);", "const running = undefined;", "the duplicate attached: one end for both"),
  m("no-watermark", "ft3", "lookup(this.fnShard(shard), rk, wire.sent ?? Number.POSITIVE_INFINITY)", "lookup(this.fnShard(shard), rk, Number.POSITIVE_INFINITY)",
    "the evicted key's resend is Unconfirmed"),
  m("unsafe-start-unrecorded", "ft4", "record(before, this.tableBounds, rk, r.sent, { tag: \"started\", ...(run !== undefined ? { run } : {}) })", "before",
    "an unsafe function's call cut by a crash is Unconfirmed"),
  m("started-read-as-new", "ft4", "if (found.tag !== \"new\") {", "if (found.tag !== \"new\" && found.why !== \"started\") {",
    "an unsafe function's call cut by a crash is Unconfirmed"),
  m("function-key-unscoped", "ft6", "const rk = keptKey(wire.name, wire.key, scope), shard = fnShardOf(wire.name, scope);",
    "const rk = keptKey(wire.name, wire.key, \"\"), shard = fnShardOf(wire.name, \"\");", "timed out waiting for both runs"),
  m("elements-dropped", "ft5", "const ended = { elements: r.elements,", "const ended = { elements: [],", "the stream's kept elements and end"),
  m("resend-despite-refusal", "ft8", "                if (ok) {\n                    send();\n", "                send();\n                if (ok) {\n",
    "a resend whose count of runs the store refused sent nothing"),
  m("end-refusal-ignored", "ft9", "const sent = ok ? end : {", "const sent = true ? end : {",
    "an end whose record the store refused is withheld"),
  m("interrupted-end-unrecorded", "ft10", "this.keepShard(r.shard, record(this.fnShard(r.shard), bounds, r.rk, r.sent, k), r.name, (ok) => {",
    "this.keepShard(r.shard, ended.exit._tag === \"Interrupt\" ? this.fnShard(r.shard) : record(this.fnShard(r.shard), bounds, r.rk, r.sent, k), r.name, (ok) => {",
    "one run: the duplicate was answered from the table"),
  m("caller-left-recorded", "ft11", "        r.done = true;\n        if (this.fnRuns.get(r.rk) === r)\n            this.fnRuns.delete(r.rk);\n        this.fnRunOf.delete(r.handle);\n        for (const id of r.keptIds)\n            this.release(id);\n    }",
    "        this.fnEnded(r, { t: \"end\", handle: r.handle, exit: { _tag: \"Interrupt\" }, toCaller: true, count: r.elements.length });\n    }",
    "a run whose caller went away did not end"),
  m("self-test-refused-start", "ft4", "            this.fnShards.set(shard, before);\n            r.done = true;\n", "            r.done = true;\n",
    "an unsafe function's call cut by a crash is Unconfirmed", true)
]
// (each mutant's exact set of failing checks, as a locked run of this batch printed it: test/mutant-run.mjs, ticket 171)
const EXACT = {
  "caller-left-recorded": ["FT11 a run whose every caller went away did not end"],
  "elements-dropped": ["FT2a a duplicate after the end gets the kept end", "FT5 a streaming call's duplicate after the end hears its elements and end; one over endBytes is Unconfirmed"],
  "end-refusal-ignored": ["FT9 an end whose record the store refuses is withheld"],
  "end-unrecorded": ["FT10 a result its Schema refuses is a crash", "FT2a a duplicate after the end gets the kept end", "FT2b a duplicate after the end gets the kept end", "FT3 after eviction a resend at or below the watermark is Unconfirmed and does not run; a newer key runs", "FT5 a streaming call's duplicate after the end hears its elements and end; one over endBytes is Unconfirmed", "FT6 the scope is part of the key", "FT7 a crash between the table's record and the end's send"],
  "function-key-unscoped": ["FT6 the scope is part of the key"],
  "interrupted-end-unrecorded": ["FT10 a result its Schema refuses is a crash"],
  "no-watermark": ["FT3 after eviction a resend at or below the watermark is Unconfirmed and does not run; a newer key runs"],
  "record-after-send": ["FT7 a crash between the table's record and the end's send", "FT9 an end whose record the store refuses is withheld"],
  "resend-despite-refusal": ["FT8 a resend whose count of runs the store refuses sends nothing; once the store takes it, the call runs again"],
  "run-while-running": ["FT1 a duplicate while the call runs attaches to it"],
  "started-read-as-new": ["FT11 a run whose every caller went away did not end", "FT4 a crash mid-run"],
  "unsafe-start-unrecorded": ["FT11 a run whose every caller went away did not end", "FT4 a crash mid-run"]
}
process.exit(runBatch({ exact: EXACT, title: "function-table", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 300_000 }))
