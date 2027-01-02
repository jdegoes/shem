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
