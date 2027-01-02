---
id: 591
title: "Console tests: browser tests' timeouts are calibrated to the runner"
state: open
kind: bug
area: [console, test, web, ci]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: [1209]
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
