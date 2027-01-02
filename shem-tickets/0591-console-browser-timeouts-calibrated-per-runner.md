---
id: 591
title: "Console tests: browser tests' timeouts are calibrated to the runner"
state: in-progress
kind: bug
area: [console, test, web, ci]
assignee: a35b1
created: 2027-01-02
updated: 2027-01-02
decisions: [1209, 1297]
resolution: null
closed_by: null
---

## Problem

The browser tests' timeouts are fixed numbers, the same on every
machine. Some are in `vitest.config.ts` (the web tier's
`testTimeout: 180_000`), some are passed per test (`it(…, 240_000)`,
`it(…, 120_000)`), and some are `walk.ts`'s step bounds (`STEP_MS`
30 s, `WAIT_MS` 60 s).

The Intel Firefox runner is several times slower than a laptop. In
run 53228409723 (jdegoes/shem fe980b9), job 164846093064 on
macos-15-intel:

- dialog-frame.walk.ts passed in 240 s, against about 48 s on the
  coordinator's machine: roughly 5 times;
- dialog-reason's one case timed out at 240 s;
- reach.walk's "Actors, then an actor by Enter" timed out at 120 s.

These are recorded in ticket 549's Log. Cost cuts (tickets 549 and 572)
shorten the walks, but a fixed timeout keeps losing to a runner that
is slow, not hung.

## Expected

Decision 1209 (provisional):

- At the start of each browser job, the tests time a fixed in-browser
  benchmark, in that job's browser. The median of a few runs is
  compared with a value recorded on a reference machine, giving a
  factor clamped to 1 to 8.
- Every timeout a browser test sets is multiplied by that factor:
  the config's per-tier test and hook timeouts, each per-test timeout,
  and `walk.ts`'s step bounds. They all go through one function, so
  none is missed, and a new one can't bypass it.
- The factor, its benchmark times and the reference are printed at
  the top of the job's log.
- Local runs use a factor of 1, so local bounds stay tight. CI is
  told apart by an explicit environment setting, not guessed.
- Budget tests (the timing tiers) keep their own per-OS budgets,
  unscaled, because they measure the product, not the walks.
- The job's own limit (`timeout-minutes` in `console.yml`) covers the
  largest scaled run, or is scaled with it.

A real hang still fails, at most 8 times later.

## Done when

- Fail-first, on main: a unit case with a planted slow benchmark (a
  stub that takes 4 times the reference) gets a factor of 4. The
  timeouts it sets are asserted: config, one per-test timeout and
  `STEP_MS`. A planted benchmark 20 times slower is clamped to 8, and
  one faster than the reference gives 1. The case fails on main.
- A `walk.ts` or config timeout that bypasses the function fails a
  unit check, for example one that scans the browser tests for numeric
  timeouts outside it.
- A test's own limit covers the bounds of the steps it takes before
  the step it tests. The planted never-returning-wait case in
  `deploys.walk.ts` has a 60 s limit, but its opening `goto`
  (`STEP_MS`, 30 s) and `quiet` (`WAIT_MS`, 60 s) may take up to 90 s
  before the planted 2 s step. A unit check asserts this for the
  planted cases.
- Local runs print a factor of 1.
- The web tier passes through the runner (`--changed origin/main`),
  plus `--tiers unit` (decision 1208). Then the next CI run prints the
  factor for each browser job; that goes in the Log.

## Log

- 2027-01-02: filed by the console lead, proposed by the coordinator
  alongside ticket 572, not instead of it. The numbers are from
  ticket 549's Log. The reference machine's dialog-frame time is the
  coordinator's reading, not measured for this ticket. The lead added
  that per-test timeouts must be scaled too, that the benchmark uses a
  median, and the job's own limit.
- 2027-01-02: the console lead read the artifact of fde4edd's Intel
  Firefox job (run 53240096095, job 164878095548,
  `walks-properties-firefox-macos-15-intel`), the last run before 572.
  Each failure's trace, `failed.png` and step line were read, and
  only steady, slow progress is counted here. Of its 5 failures, 3
  belong to this ticket and 2 to ticket 575:
  - `reach.walk.ts`, "Actors, then an actor by Enter, back by Escape,
    Events and one type's actors by the palette": the test's 120 s
    limit. The trace has 879 actions over 114 s, none over 3 s
    (median 13 ms). That is steady and slow, so it belongs here.
  - `dialog-reason.walk.ts`, "local, production, a 501 and
    Interrupt": the 240 s limit. The trace is the case's own (the
    `prod` connection), one of its walks: 180 actions over 78.5 s,
    none over 3.5 s, with no gap over 3 s. It is the same pattern as
    549's dialog-frame (179 s, then 240 s), so it belongs here. The
    rename ENOENT beside it is ticket 588, fixed by 572 after this
    commit.
  - `deploys.walk.ts`, "planted: a wait that never returns fails at
    its step": the 60 s limit. The repaired trace (truncated, likely
    by ticket 588's shared trace path; unverified) shows a steady
    opening (128 actions over 56 s, none over 3 s). The planted 2 s
    step had started at 56 s, and the limit ended it first. The
    console did not hide a hang: the page was drawn ("updated just
    now"). The cause is the test's limit, which is below its own
    opening steps' bounds, so this ticket gains the Done-when item on
    test limits.
  - `header-status.walk.ts`, "at 800px, lost (garbled)" and "at
    760px, lost (garbled)": each stuck on one step, the chip wait, for
    60 s with the chip reading "connected" (800px's error line, and
    760px's screenshot and repaired trace). That is ticket 575's
    defect, as on Ubuntu and macOS, and not this ticket's.
- 2027-01-02: after 572, on 939f686 (run 53253993271, job
  164921514605), the three Intel Firefox failures this ticket took
  from fde4edd passed: reach.walk in 68 s, dialog-reason.walk in
  131 s, and deploys.walk with its planted case. The tier ran 2167 s
  where it had run 5239 s. This ticket stays open: one green run is
  not a margin, and the Done-when item on test limits still holds.
  It is worth less now, though. Whoever takes it should first read
  the Intel times over a few runs after 572.
- 2027-01-02: ticket 615 may be the same shape as this ticket's
  Done-when item on test limits. A planted two-walk case with a 60 s
  bound may have timed out in its second walk on Intel WebKit. If 615
  confirms that, the unit check on test limits must cover planted
  cases with more than one walk, not only single-walk ones. 615's
  other half, a parent asserting why each planted case failed, stays
  615's own.
- 2027-01-02: ticket 589 adds two browser timeouts beside `STEP_MS`
  and `WAIT_MS` in `test/system/web/walk.ts`: `SECOND_LOOK_MS` (10 s,
  the second look's click window) and `QUIET_WATCH_MS` (2 s, its
  no-click watch). Both go through this ticket's factor. The 400 ms
  fast look stays fixed: a control slower than it only costs a second
  look.
- 2027-01-02: taken on t591. First, the Intel times after 572. On
  939f686 (run 53253993271) the three Intel browser jobs failed only
  on header-status (ticket 575). On d9467e7 (run 53260628433) they
  failed only on walk.walk's two-walk artifacts case (ticket 615). No
  step bound or test limit of this ticket's set failed again. It
  still goes ahead: the slowest Intel walks (connect 79 to 95 s,
  actor-tabs 81 s, reach 66 to 71 s, events 71 s, in those jobs'
  `[walk]` lines) against their 120 s limits leave a margin of 1.3 to
  1.7 times. That is too thin for one slow day.
- 2027-01-02: built (decision 1297). `test/system/web/bounds.ts` holds
  `scaled(ms)` and every bound, which walk.ts re-exports:
  - `STEP_MS`, `WAIT_MS`, `SECOND_LOOK_MS`, `QUIET_WATCH_MS`,
    `PLANT_TWO_WALKS_MS`, the plants' bounds, and a new `LAUNCH_MS`;
    walk.ts's own 2 s for a stuck step's note (`NOTE_MS`) is scaled
    too;
  - every browser test's per-test and hook limits, each Playwright
    `timeout:`, and the web and parity tiers' config timeouts go
    through `scaled`;
  - `launch()` gives each context and page `STEP_MS` as its default
    action and navigation timeout (Playwright's own 30 s, scaled),
    and bounds the launch by `LAUNCH_MS` (Playwright's own is 180 s).

  `test/calibrate.mjs` runs the benchmark: 60 round trips, each
  drawing a 200-row table and reading its layout. The median of 5
  runs, after one warm-up, is set against the reference and clamped
  to 1 to 8. The runner calibrates once per browser its tiers walk in
  (`browser` in tiers.mjs), before the build. It prints one `[run]
  factor ...` line each and gives the tier `$SHEM_CONSOLE_FACTOR`.
  The benchmark runs only with `$SHEM_CONSOLE_CALIBRATE=1`, which
  console.yml sets for every job. Without it the factor is 1 and the
  line says so.

  Three things are not scaled. The timing tiers' budgets keep their
  own per-OS values. The fast look's 400 ms stays fixed. The job's
  `timeout-minutes` is not scaled either: the job measures the factor
  only once it runs, and a run that passes takes no longer for larger
  bounds. Job times over the last 12 finished Console runs: the least
  headroom is Intel Firefox (`properties-firefox`, macos-15-intel).
  It took 5620 s in run 53240096095, before 572, against its 100 min,
  so 1.07 times. After 572 it took 2452 and 3184 s, so 1.88 times.
  Next is Intel `test`, 3939 s against 90 min, 1.37 times. Every
  other job has at least 1.31 times: macOS Firefox, 4107 s.
- 2027-01-02: the reference is provisional: this machine, where the
  bounds were set (ticket 548), measured at background priority under
  the suite lock, with a load average near 40. The console lead ruled
  that this is a biased constant. It is slow, so every CI factor comes
  out low, and it depends on the machine's load that hour. The
  reference is to be CI's Ubuntu x64 jobs' medians instead, a runner
  that passes with today's limits, so its factor is 1 by definition.
  Every CI job prints its benchmark. The first CI run after landing
  sets the reference from the Ubuntu x64 medians, in a follow-up
  commit on this ticket, and the Log keeps both. The local values,
  each the median of five medians of five runs: Chromium 861 ms,
  Firefox 1093 ms, WebKit 488 ms. A first try with 20 round trips
  (about 0.3 s a run) was too noisy (Firefox medians 830, 326 and
  360 ms), so each run does 60.
- 2027-01-02: the check on planted limits (test/unit/
  browser-timeouts.test.ts) lists every planted case. That is each
  walk file's case named `planted...` and each of the artifacts
  plant's. Each gets the bounds of the steps it takes, walk by walk:
  a launch, then its steps.
  - The deploys plant needs `LAUNCH_MS`, goto, quiet, and its planted
    2 s: 122 s against its 60 s limit. Its limit is now 180 s,
    scaled.
  - The shop plant's steps come to 195 s under its 240 s.
  - The case of two walks has two launches, 60 s under 180 s (615).
    Its closes are not bounded (the trace write), so the check can't
    cover them.
  - The timed-out case must be held past its own limit.

  The scan first flagged `rows(page, 5)` in backend.walk.ts, a count
  and not a bound, so a step's bound is now read from `step(` calls
  only.
- 2027-01-02: fail-first on main 11b40c7f4, with only the new modules
  and tests copied in, `--tiers unit`, exit 1, 4 failed. The 4x case
  gave `web's test timeout: expected 180000 to equal 720000`. The
  scan found web's test timeout unscaled. By its patterns main has
  253 bypasses in its browser tests: 184 test and hook limits, 63
  `timeout:` options, 5 bounds and 1 quiet, plus the config's 4. The
  planted-limits check gave `the deploys plant's limit 60000 ms is
  under the bounds of its walk, 122000 ms`. test-scripts found the
  web tier naming no browser. At the fix the unit tier passed, exit
  0.
- 2027-01-02: at factor 2 (`$SHEM_CONSOLE_FACTOR=2`), under the suite
  lock, deploys.walk and walk.walk passed 25 of 25. Their assertions
  read scaled values: the planted step's message and the artifacts
  plant's `Test timed out in 20000ms`. With
  `$SHEM_CONSOLE_CALIBRATE=1`, `--planted --tiers web,parity` printed
  `factor 1 for chromium: the benchmark's median 304 ms (304, 298,
  307, 298, 304 ms) against the reference's 861 ms, clamped to 1 to
  8`. So the provisional local reference, taken under load, is about
  3 times slow, as the console lead said.
- 2027-01-02: after the rebase onto ee9c7d9e0 (589's follow-up), the
  web timing tier failed twice in `--properties --changed`. Its one
  case hit its 120 s limit with no `[timing]` line. That was this
  ticket's bug. The mechanical rewrite had turned `watch`'s in-page
  `setTimeout(…, 100)` into `scaled(100)`, and `scaled` doesn't exist
  in the page, so the page's promise never settled. It is 100 again.
  Two checks now guard against it:
  - every `}, scaled(…)` line closes a test, hook or describe;
  - a TypeScript scan of each function a browser test gives the page
    (evaluate, evaluateAll, evaluateHandle, waitForFunction,
    addInitScript, `$eval`, `$$eval`, by name or inline) fails on any
    imported value it references. The bypass scan skips those
    functions' lines, as the page's own delays are not timeouts.

  Both are proven on a planted copy of `watch`: `scaled` in the page
  is found at its line, and 100 there is neither a reference nor a
  bypass. While stopping a queued loop for this, I edited the
  worktree after its build, before its first run printed anything. It
  was stopped by its own PID, and its logs were discarded.
- 2027-01-02: first-slice-timing.walk, 5 runs each side under the
  suite lock, each line stamped from the run's start. At ee9c7d9e0: 5
  of 5 passed, first `[timing]` line at 8.69, 7.98, 7.97, 8.00 and
  8.07 s, runs 25.4 to 26.1 s. At the fix: 5 of 5 passed, first line
  at 8.08, 7.95, 7.95, 7.97 and 8.02 s, runs 25.3 to 25.6 s. The
  startup is the same, so `launch()`'s defaults and `LAUNCH_MS` cost
  nothing there.
- 2027-01-02: landing runs on ee9c7d9e0, all through the runner after
  the core build and the reinstall, each printing `factor 1 ... not
  calibrated` for its browsers:
  - `--changed`, at the commit before the in-page fix: exit 0.
    Build, unit 889, integration 210, web 155 (302 s), tui, parity
    30, acceptance. The fix since reaches only the unit tier and the
    timing walk.
  - `--tiers unit`, at the fix: exit 0, 891.
  - `--properties --changed`, at the fix: exit 0. Unit (full budgets)
    891, web timing, web on Firefox 155 (376 s), WebKit 155 (282 s),
    tui timing, integration (full) 220, golem actor detail, web on
    Cluster 3.

- 2027-01-02: the scan's 253 on main were bypasses, and the fix moved
  every one of them to `scaled`. None remain, and there is no
  allowlist: the check asserts the list of bypasses is empty, so any
  new unscaled timeout fails it. It skips only two kinds of line, as
  neither is a test's wait for the browser: the lines of functions
  that run in the page, where `scaled` does not exist, and timers in
  an in-page script's string. The timing tests' budgets are measured
  limits, not waits, and are left unscaled by design (decision 1297).
  Still open: the next CI run prints each browser job's factor and
  its Ubuntu x64 medians, and a follow-up commit sets the reference
  from those.
