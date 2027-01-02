// The mutants of ticket 313's densifying probe, applied to a private copy of the built tests (dist/test/gates.js;
// ../../shem/test/mutant-run.mjs), caught only when GD8 fails in its own words:
// - `densify-never`: the probe starts at its slots (GD8's 1 s), not its floor, and keeps them however sparse it is (the
//   steer does nothing). After GD8's first look its slots are still its 1 s, and GD8 fails as such: by its verdict
//   it could not, since a probe kept at its slots reached one late, at a lower ρ (r313-r1's unlocked batch).
// - `stops-early`: the probe stops sampling at its first steer that finds it sparse (its slot set past the run), a
//   probe that stops before its estimate is tight enough to judge the bound. GD8 must say it stopped (ticket 620:
//   judged by its floors at the deadline, it was a no-verdict at floors of 81 ms). By order, not time: stopped 3 s in,
//   as before ticket 621's follow-up, GD13's probe had its verdict at 2.7 s at ρ 0.65, and GD13 passed.
// - `extend-never`: a crash test too sparse for a verdict never extends its span (`extendWhileSparse` returns at
//   once). GD9's stand-in, sparse for 3 rounds, is extended none.
// - `cap-ignored`: the extension has no cap, so one that never reaches a verdict runs on. GD9's stand-in runs past its
//   cap, and GD9 fails as such.
// The first two act only on a densifying probe and the last two only on the extension; GD1 to GD7 use fixed slots, so
// each fails GD8 or GD9 alone.
// Ticket 476's, on GD3's judgement (`judgeGaps`) and the probe's asking:
// - `bound-widened`: the run's longest ask added to every commit's bound, as GD3 judged before. GD10's 13 ms gaps,
//   one commit's ask descheduled 15 ms, are then too short for every commit: it judges none and fails its control.
// - `judged-by-return`: a commit judged by when its winning ask returned, not began. GD10's commit whose winning ask
//   returned 20 ms past its gap is judged late.
// - `asks-apart`: the probe asks again 50 ms after a refusal, not ASK_EVERY, as SQLite's busy handler sleeps. Its
//   asks skip the holder's gaps, and GD3 finds commits that took the lock after a gap they could not miss.
// Ticket 457's, on GD6's sampler:
// - `sample-mid-slot`: each sample taken at its slot's middle, not at a uniform time in it (aliasing). GD6 finds its
//   samples' places in their slots not uniform ("the probe's samples are not uniform in their slots"), whatever its
//   holder's phase. Run on GD6 alone. A control runs the target unmutated first; a crash, a timeout or no verdict is
//   a harness error. `--check`: only that each edit applies once.
// Ticket 593's, on what a run too sparse for the bound is judged by (GD7, run alone):
// - `sparse-no-verdict`: a run whose gates were met while the probe was too sparse gives no verdict and fails, as before
//   ticket 593 (GD7: "report's failures: true, true, true, false");
// - `sparse-gate-estimate`: a gate read while the probe is too sparse is its estimate, not its ceiling, so a step can be
//   cut off by a bound not known to a factor of 2 (GD7: "a gate read while too sparse is not its ceiling").
// Ticket 603's, on the samples being pure asks (GD11, run alone):
// - `sample-commits`: a sample that finds the lock free writes and holds it 20 ms, as the probe's commits did when
//   they were made on the samples, before it lets it go (under a slot, so the sampler keeps its slots). Its thread
//   waits out the hold, so no sample sees it, and ρ reads under the held fraction, which counts it (GD11: "the probe's
//   own commits held 60 ms each, the probe measured ρ").
// Ticket 608's, on the sampler's margin (GD12, run alone):
// - `margin-max`: the margin the latest lateness of the last 100 firings, as before, not their 1 − PROBE_SHARE
//   quantile. One stall of the sampler then sets its floor, that margin over its share, at its slots for the next 100
//   firings, and it gives no verdict (GD12: "no verdict").
// Ticket 612's, on GD8's judgement of its verdict (GD13, run alone):
// - `verdict-reread`: GD8 asks the probe again after its loop, as before, not judging the verdict its loop read. A
//   verdict lost as soon as it is given then reads as none (GD13: "no verdict").
// Ticket 620's, on GD8's judgement of a probe that stops (GD14, run alone):
// - `quiet-ignored`: GD8 no longer fails a probe that stopped sampling, as before: judged at the deadline by the
//   samples its floors allowed, a probe stopped is judged as none given or as its floors' shortfall (GD14: "not as
//   stopped").
// Ticket 621's, on the committer's slot (GD15, run alone):
// - `slot-kept`: the committer keeps a slot's length from its start, as before, not its slot as it is now. An early
//   reading of ρ near 1 sets a slot of about 13 s, and it keeps it (GD15: "commits in the last 10 s").
// - `slot-restarted`: a slot cut short begun again from now, as ticket 621 first did, not ended: a slot whose commit
//   had come gives a second at once, more than one a slot (GD15: "more than one a slot").
// GD8, GD12, GD13 and GD14 share one body, so a mutant of GD8's steering fails all four.
// Run after `npm run build`: node test/gates-derive-mutants.mjs [--check] [log dir].
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { checkEdits, runBatch } from "../../shem/test/mutant-run.mjs"

const root = join(dirname(fileURLToPath(import.meta.url)), "..")
const GATES = "dist/test/gates.js"
const targets = { gatesDerive: { test: "dist/test/gates-derive.js", check: "GD8", style: "tap" }, gatesDerive9: { test: "dist/test/gates-derive.js", check: "GD9", style: "tap" },
  // (each of ticket 476's on its check alone: the judgement's mutants change GD3's too, whose failure then depends on
  // the machine's load, an ask descheduled or not, so no exact set would hold)
  gatesDerive3: { test: "dist/test/gates-derive.js", check: "GD3", style: "tap", env: { SHEM_GATES_DERIVE_ONLY: "GD3" } },
  gatesDerive10: { test: "dist/test/gates-derive.js", check: "GD10", style: "tap", env: { SHEM_GATES_DERIVE_ONLY: "GD10" } },
  gatesDerive6: { test: "dist/test/gates-derive.js", check: "GD6", style: "tap", env: { SHEM_GATES_DERIVE_ONLY: "GD6" } },
  gatesDerive7: { test: "dist/test/gates-derive.js", check: "GD7", style: "tap", env: { SHEM_GATES_DERIVE_ONLY: "GD7" } },
  gatesDerive11: { test: "dist/test/gates-derive.js", check: "GD11", style: "tap", env: { SHEM_GATES_DERIVE_ONLY: "GD11" } },
  gatesDerive12: { test: "dist/test/gates-derive.js", check: "GD12", style: "tap", env: { SHEM_GATES_DERIVE_ONLY: "GD12" } },
  gatesDerive13: { test: "dist/test/gates-derive.js", check: "GD13", style: "tap", env: { SHEM_GATES_DERIVE_ONLY: "GD13" } },
  gatesDerive14: { test: "dist/test/gates-derive.js", check: "GD14", style: "tap", env: { SHEM_GATES_DERIVE_ONLY: "GD14" } },
  gatesDerive15: { test: "dist/test/gates-derive.js", check: "GD15", style: "tap", env: { SHEM_GATES_DERIVE_ONLY: "GD15" } } }
const STEER = "const next = now().sparse ? Math.max(floor(), cur / 2) : Math.min(slot, cur * 2);"
const EXTEND = "while (gauge.sparse()) {"
const CAP = "if (performance.now() - began >= cap)"
const GD9 = "GD9 a crash test too sparse for a verdict extends its span with its own calls until the probe gives one, never past its cap"
const FIRST = "const first = densify ? Math.min(slot, early / PROBE_SHARE) : slot;"
const JUDGED_GAP = "const gap = gaps.find(([a, b]) => b - Math.max(a, f.asked) >= r);"
const JUDGED_LATE = "if (f.began > gap[1])"
const ASK_AGAIN = "after(${ASK_EVERY}, attempt)"
const SAMPLE_FIRST = "const next = () => at(edge + Math.random() * w)"
const SAMPLE_NEXT = "const following = edge + Math.random() * w"
const SPARSE_MET = "if (sparse && Exit.isSuccess(exit)) {"
const MARGIN_Q = "sorted[Math.ceil(${1 - PROBE_SHARE} * sorted.length) - 1]"
const DERIVE = "dist/test/gates-derive.js"
const SHORT = "if (!verdict && allowed < nNow)"
const NONE = "assert.ok(verdict, "
const QUIET = "if (performance.now() - firedAt > quietMax)"
const RESLOT = "const reslot = () => {"
const PURE_ASK = 'db.exec("rollback"); return 0'
const SPARSE_GATE = "d.sparse ? base + (st.commits + st.hops) * W_MAX :"
const mutants = [
  { name: "densify-never", target: "gatesDerive", file: GATES, edits: [[FIRST, "const first = slot;"], [STEER, "const next = cur;"]],
    expect: "never went below its 1000 ms (" },
  { name: "stops-early", target: "gatesDerive", file: GATES,
    edits: [[STEER, "const next = now().sparse ? 1e9 : Math.min(slot, cur * 2);"]],
    expect: "the probe stopped sampling" },
  { name: "extend-never", target: "gatesDerive9", file: GATES, edits: [[EXTEND, "while (false) {"]],
    expect: "was extended undefined round(s)" },
  { name: "cap-ignored", target: "gatesDerive9", file: GATES, edits: [[CAP, "if (performance.now() - began >= 1e9)"]],
    expect: "a probe never giving a verdict ran" },
  { name: "bound-widened", target: "gatesDerive10", file: GATES, edits: [[JUDGED_GAP, "const gap = gaps.find(([a, b]) => b - Math.max(a, f.asked) >= r + ask);"]],
    expect: "commits judged, where each asked through a 13 ms gap" },
  { name: "judged-by-return", target: "gatesDerive10", file: GATES, edits: [[JUDGED_LATE, "if (f.took > gap[1])"]],
    expect: "a probe that took the lock in each gap it could not miss was judged late" },
  { name: "asks-apart", target: "gatesDerive3", file: GATES, edits: [[ASK_AGAIN, "after(50, attempt)"]],
    expect: "commits missed a gap they could not miss" },
  { name: "sample-mid-slot", target: "gatesDerive6", file: GATES, edits: [[SAMPLE_FIRST, "const next = () => at(edge + 0.5 * w)"], [SAMPLE_NEXT, "const following = edge + 0.5 * w"]],
    expect: "the probe's samples are not uniform in their slots" },
  { name: "sparse-no-verdict", target: "gatesDerive7", file: GATES,
    edits: [[SPARSE_MET, "if (sparse && (Exit.isSuccess(exit) || String(exit.cause).includes(\"not done within its gate\"))) { console.log(`not ok - ${name}: liveness: no verdict, ${gauge.why()}`); return true; } if (false) {"]],
    expect: "report's failures: true, true, true, false" },
  { name: "sparse-gate-estimate", target: "gatesDerive7", file: GATES, edits: [[SPARSE_GATE, "false ? base + (st.commits + st.hops) * W_MAX :"]],
    expect: "a gate read while too sparse is not its ceiling" },
  { name: "sample-commits", target: "gatesDerive11", file: GATES,
    edits: [[PURE_ASK, 'db.exec("create table if not exists t_sampled (x)"); db.exec("insert into t_sampled values (1)"); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20); db.exec("commit"); return 0']],
    expect: "the probe's own commits held 60 ms each, the probe measured ρ" },
  { name: "margin-max", target: "gatesDerive12", file: GATES, edits: [[MARGIN_Q, "Math.max(...lateness)"]], expect: "no verdict" },
  { name: "verdict-reread", target: "gatesDerive13", file: DERIVE, edits: [[SHORT, "if (gauge.sparse() && allowed < nNow)"], [NONE, "assert.ok(!gauge.sparse(), "]],
    expect: "no verdict" },
  { name: "quiet-ignored", target: "gatesDerive14", file: DERIVE, edits: [[QUIET, "if (false)"]], expect: "not as stopped" },
  { name: "slot-kept", target: "gatesDerive15", file: GATES, edits: [[RESLOT, "const reslot = () => { return;"]], expect: "commits in the last 10 s" },
  { name: "slot-restarted", target: "gatesDerive15", file: GATES, edits: [[RESLOT, "const reslot = () => { const now0 = performance.now(); if (edge + w > now0 + cur) { clearTimeout(timer); edge = now0; w = cur; next() } return;"]], expect: "more than one a slot" }
]
const args = process.argv.slice(2)
// (`--check`: each mutant's edits as a run applies them, the core's `checkEdits`, ticket 315)
if (args.includes("--check")) process.exit(checkEdits({ title: "cluster gates-derive mutants", root, mutants }))
const logDir = args.find((a) => !a.startsWith("--")) ?? join(tmpdir(), `cluster-gates-derive-mutants-${process.pid}`)
// (each mutant's exact set of failing checks: GD8 alone, the others' probes fixed; test/mutant-run.mjs, ticket 171). A
// check is named by its line up to its first ": ", and GD8's line has none, so its name is its whole line (r313c)
const GD3 = "GD3 on a file another process holds 100 ms in every 110, the probe takes the lock in the next gap"
const GD10 = "GD10 GD3 judges each commit by its own asks"
const GD8 = "GD8 a densifying probe starts at its own cost over its share, and on a file held 80% of the time gives a verdict where its 1 s slots could not"
const GD7 = "GD7 a probe whose samples are too few for its σ says so, and its run is judged by its own progress"
const GD6 = "GD6 on a file another process holds for the middle half of each of the probe's slots, in phase with them, ρ is the occupancy measured, within 4 binomial σ"
const GD11 = "GD11 on GD2's file with the probe's own commits held 60 ms each, as disk load holds them, the probe's ρ is the fraction of the time the lock was held, the probe's own holds with the other's, within 4 binomial σ"
const GD12 = "GD12 GD8's probe with its sampler stalled 400 ms once, as a pause under load stalls it, still densifies and gives a verdict, its spin within its share"
const GD13 = "GD13 GD8's probe whose verdict is lost as soon as it is given, as one at its band's edge can be, is judged on the verdict it gave"
const GD14 = "GD14 GD8 judges a probe that stops sampling as stopped, whatever its floors allow"
const GD15 = "GD15 a committer whose slot was set long by an early reading keeps to its slot as it is now"
const EXACT = {
  "densify-never": [GD8, GD12, GD13],
  "stops-early": [GD8, GD12, GD13],
  "extend-never": [GD9],
  "cap-ignored": [GD9],
  "bound-widened": [GD10],
  "judged-by-return": [GD10],
  "asks-apart": [GD3],
  "sample-mid-slot": [GD6],
  "sparse-no-verdict": [GD7],
  "sparse-gate-estimate": [GD7],
  "sample-commits": [GD11],
  "margin-max": [GD12],
  "verdict-reread": [GD13],
  "quiet-ignored": [GD14],
  "slot-kept": [GD15],
  "slot-restarted": [GD15]
}
process.exit(runBatch({ exact: EXACT, title: "cluster gates-derive", root, logDir, folders: ["dist", "test"], targets, mutants, timeout: 240_000 }))
