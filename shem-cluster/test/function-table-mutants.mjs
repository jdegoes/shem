// The mutants of a function's table of calls by key on Effect Cluster (decision 833, ticket 118 F2), each applied to
// the built code (dist/src/shem-cluster.js; one to the installed core's dist) and judged by test/function-table.ts:
// - table-bypassed: a call one per key runs as any other (its `Run` never claims its key): CFT2's new handle with the
//   same key runs again.
// - attach-runs: a key running at another call's entity is answered "new", so its duplicate runs beside it: CFT1's
//   duplicate never attaches.
// - end-unrecorded: a run's end is not recorded in its table (`Ended`), its mark only taken out: CFT2's duplicate after
//   the end runs again.
// - interrupted-end-unrecorded: an interrupted end (a crash) is not recorded, told as a run that left: CFT10's
//   duplicate of a crashed call runs again.
// - end-refusal-ignored: an end whose record the store refused is sent as it is: CFT9's caller hears it, not
//   `Unconfirmed`.
// - send-before-record: a run's end is sent before its record is asked: CFT9's caller hears it, whatever the record.
// - no-watermark: a claim is looked up with no first send, so no evicted key is refused: CFT3's evicted key runs.
// - scope-dropped: a call's shard and key in its table drop its scope: CFT6's two actors' calls of one key run once.
// - unsafe-reruns: a key claimed again by its own entity after its runner ended, its unsafe start recorded, runs again:
//   CFT4's unsafe function runs twice.
// - caller-left-recorded: a run every caller left is recorded as interrupted: CFT11's key hears that, not a new run.
// - attached-unheard: a call attaching hears none of the run's elements so far: CFT1's attached stream misses one.
// - first-left-stops-run: the run's own caller going away stops it, calls attached or not: CFT12's attached call never
//   hears its end.
// - direct-bare-report: the implementation's `direct` run (the installed core's dist/src/shem/internal/launch.js), which
//   a call one per key from Effect code runs on Cluster as on memory (its caller's implementation, `triggeredWith`),
//   reports a result its Schema refuses in the encode failure's own words, not `defectReport`'s: CFT10's report.
//   Re-aimed from execute-bare-report (core's `executeCall`), a path CFT10's call never takes: run12's batch,
//   2026-12-27, found it not caught, and a probe of the run showed the triggered implementation picked.
// Each runs on a private copy of the package, the installed core with it (code/shem/test/mutant-run.mjs): a control
// first, unmutated, and a mutant caught only when its check fails in its own words (`expect`). Self-test: no-watermark,
// judged by CFT1 (no eviction there), must be reported not caught. `--check`: only that each edit applies once.
// Run after `npm run build` (npm test does): node test/function-table-mutants.mjs [--check] [log dir].
import { readFileSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const JS = "dist/src/shem-cluster.js"
const LAUNCH = "node_modules/shem/dist/src/shem/internal/launch.js"
// (each target run alone, `SHEM_FT_ONLY`: the file's other checks are no part of its verdict)
const tap = (check) => ({ test: "dist/test/function-table.js", check, style: "tap", env: { SHEM_FT_ONLY: `${check} ` } })
const targets = Object.fromEntries(["CFT1", "CFT2", "CFT3", "CFT4", "CFT6", "CFT9", "CFT10", "CFT11", "CFT12"].map((c) => [c, tap(c)]))
const NO_WATERMARK = [["lookup(s.table, a.rk, a.sent ?? Number.POSITIVE_INFINITY)", "lookup(s.table, a.rk, Number.POSITIVE_INFINITY)"]]
const mutants = [
  { name: "table-bypassed", target: "CFT2", file: JS, edits: [["                if (wire.scope !== undefined)\n                    return Rpc.fork(keyedCall(", "                if (false)\n                    return Rpc.fork(keyedCall("]],
    expect: "a new handle with the same key: the kept end" },
  { name: "attach-runs", target: "CFT1", file: JS, edits: [['return Effect.succeed(answer({ tag: "running", at: mark }));', 'return Effect.succeed(answer({ tag: "new" }));']],
    expect: "the duplicate attached" },
  { name: "end-unrecorded", target: "CFT2", file: JS, edits: [['const table = record(s.table, tableBounds, a.rk, a.at, k0.tag === "ran"', 'const table = s.table; void ((_) => _)(k0.tag === "ran"']],
    expect: "a new handle with the same key: the kept end" },
  { name: "interrupted-end-unrecorded", target: "CFT10", file: JS, edits: [["entity, end: JSON.stringify(ended), run: r }", 'entity, ...(ended.exit._tag === "Interrupt" ? {} : { end: JSON.stringify(ended) }), run: r }']],
    expect: "without running" },
  { name: "end-refusal-ignored", target: "CFT9", file: JS, edits: [['const end = said === "ok" ? w :', "const end = true ? w :"]],
    expect: "an end whose record the store refused is withheld" },
  { name: "send-before-record", target: "CFT9", file: JS, edits: [
    ["const recorded = Effect.tap(askTable(", "const recorded = Effect.andThen(Effect.sync(() => { for (const l of listeners) toListener(l, w, r, count + 1, answers); if (!firstGone) toFirst(w); }), Effect.tap(askTable("],
    ["return held === undefined ? Effect.void : Effect.promise(() => held); }));", "return held === undefined ? Effect.void : Effect.promise(() => held); })));"],
    ["                    for (const l of listeners)\n                        toListener(l, end, r, count + 1, answers);\n                    if (!firstGone)\n                        toFirst(end);\n", "                    void end;\n"]],
    expect: "an end whose record the store refused is withheld" },
  { name: "no-watermark", target: "CFT3", file: JS, edits: NO_WATERMARK, expect: "the evicted key is Unconfirmed" },
  { name: "scope-dropped", target: "CFT6", file: JS, edits: [["fnShardOf(wire.name, scope), rk: keptKey(wire.name, wire.key, scope)", 'fnShardOf(wire.name, ""), rk: keptKey(wire.name, wire.key, "")']],
    expect: "two actors' calls of one key: two runs" },
  { name: "unsafe-reruns", target: "CFT4", file: JS, edits: [['if (found.tag === "unconfirmed" && found.why === "started")\n                            return Effect.as(save(', "if (false)\n                            return Effect.as(save("]],
    expect: "cftunsafe: 1 runs begun" },
  { name: "caller-left-recorded", target: "CFT11", file: JS, edits: [["`left:${entity}#r${runNo}`, { rk: k.rk, at: k.at, entity })", '`left:${entity}#r${runNo}`, { rk: k.rk, at: k.at, entity, end: JSON.stringify({ elements: [], exit: { _tag: "Interrupt" }, count: 0 }) })']],
    expect: "the same key after a run every caller left" },
  { name: "attached-unheard", target: "CFT1", file: JS, edits: [["                    for (const w of soFar)\n                        toListener(l, w, runNo, (w.i ?? 0) + 1, chain);\n", ""]],
    expect: "the attached stream heard what the run emitted before it attached" },
  { name: "first-left-stops-run", target: "CFT12", file: JS, edits: [["                        if (listeners.length === 0)\n                            leave();\n                        return Effect.void;", "                        leave();\n                        return Effect.void;"]],
    expect: "the attached call's end" },
  { name: "direct-bare-report", target: "CFT10", file: LAUNCH, edits: [["report(defectReport(String(f.name), `${what} does not encode", "report(((n, d) => d)(String(f.name), `${what} does not encode"]],
    expect: "in defectReport's wording" },
  { name: "self-test-wrong-target", target: "CFT1", file: JS, edits: NO_WATERMARK, expect: "the duplicate attached", selfTest: true }
]
// (each mutant's exact set, ticket 171: recorded from a real run of this batch in its landing's lock; the sets once
// given by target name alone were never a run's, and run12's batch, 2026-12-27, was their first judgement)
const exact = {
  "table-bypassed": ["CFT2 a duplicate after the end gets the kept end, after a restart too; two timed triggers with one key run once"],
  "attach-runs": ["CFT1 a duplicate while the call runs attaches to it"],
  "end-unrecorded": ["CFT2 a duplicate after the end gets the kept end, after a restart too; two timed triggers with one key run once"],
  "interrupted-end-unrecorded": ["CFT10 a result its Schema refuses is a crash"],
  "end-refusal-ignored": ["CFT9 an end whose record the store refuses is withheld"],
  "send-before-record": ["CFT9 an end whose record the store refuses is withheld"],
  "no-watermark": ["CFT3 the watermark"],
  "scope-dropped": ["CFT6 the scope is part of the key"],
  "unsafe-reruns": ["CFT4 the runner ends mid-run"],
  "caller-left-recorded": ["CFT11 a run whose every caller went away did not end"],
  "attached-unheard": ["CFT1 a duplicate while the call runs attaches to it"],
  "first-left-stops-run": ["CFT12 a run whose first caller goes away while a call is attached goes on for it"],
  "direct-bare-report": ["CFT10 a result its Schema refuses is a crash"],
}
const args = process.argv.slice(2)
if (args.includes("--check")) {
  const stale = mutants.filter((m) => m.edits.some(([from]) => readFileSync(join(root, m.file), "utf8").split(from).length !== 2)).map((m) => m.name)
  if (stale.length > 0) { console.log(`not ok - function-table mutants: not found once (the code changed): ${stale.join(", ")}`); process.exit(1) }
  console.log(`ok - function-table mutants: each of ${mutants.length} applies once`)
  process.exit(0)
}
const given = args.find((a) => !a.startsWith("--"))
const logDir = given ?? join(tmpdir(), `cluster-function-table-mutants-${process.pid}`)
const code = runBatch({ title: "cluster function-table", root, logDir, folders: ["dist", "test", "node_modules/shem"], targets, mutants, exact, timeout: 300_000 })
if (given === undefined && code === 0) rmSync(logDir, { recursive: true, force: true })
else console.log(`# cluster function-table mutants: logs in ${logDir}`)
process.exit(code)
