---
id: 418
title: "Console tests: the TUI's median start is over its 1 500 ms budget on Intel CI"
state: closed
kind: bug
area: [console, tests, console-tui]
assignee: the TUI host agent (console-tui-host)
created: 2026-12-31
updated: 2026-12-31
decisions: [916, 1022]
resolution: fixed
closed_by: null
---

## Problem

Console CI run 52922244571 on jdegoes/shem (40fe119, the sync of main
b3983fba0, ticket 413) failed on macos-15-intel only, at
`npm run properties`' tui timing tier:

```text
AssertionError: the median start 1704 ms is over 1500 ms
[run] stopped at the tui timing tier: it failed (1) after 34 s
```

The check is ticket 189's, in
`code/shem-console/test/system/tui/first-slice-timing.frames.ts`: the
median of five starts, from spawn to the first frame that shows the
list, must be under `START_BUDGET_MS` (1 500 ms). The other three
runners passed, and earlier Intel runs passed (for example 52917761484
on 2475184).

Either the start got slower since (tickets 340's keys, 198's Overview
or 200's list drawing more before the first frame), or the budget does
not hold on the slowest runner. A budget that fails on one runner and
passes on the next is not a flake: one of the two is wrong.

## Expected

The TUI starts within the budget the architecture note records, on
every runner CI uses, or the budget is changed by a decision that says
where it holds and why.

## Plan

- Measure the start's phases (spawn, Bun's load, the first query, the
  first frame) locally and on the Intel runner's log, and compare
  with the runs before #340, #198 and #200 landed.
- If the start regressed, fix it. If not, take the budget to a
  decision with the numbers.

## Done when

- The start's phases are recorded in the Log, with the cause.
- The tui timing tier passes on all four runners, in a CI run named
  in the Log.
- The console's `npm test` and `npm run properties` pass.

## Log

- 2026-12-31: filed from CI run 52922244571 (macos-15-intel).
- 2026-12-31: no regression; the Intel runner scatters. The numbers
  below are the median of five starts, in ms, from each Console run's
  `[timing] tui start` line (`gh run view --log` on jdegoes/shem),
  oldest first. A dash means the run printed none on that runner: it
  stopped earlier, or the job was cut.

  | Run | Main | Intel | macos-15 | ubuntu | ubuntu-arm |
  | --- | --- | --- | --- | --- | --- |
  | 52873521398 | 5c0c4b1 | 966 | - | 604 | 516 |
  | 52878687826 | daa34e0 | 1297 | 534 | 615 | 517 |
  | 52886666938 | b593413 | 1170 | 457 | 451 | 504 |
  | 52889418890 | 71457e4 | **1606** | 396 | 437 | 500 |
  | 52891522540 | fa765e8 | 1045 | 569 | 609 | 344 |
  | 52893463473 | f30cb23 | 1328 | 457 | 647 | 342 |
  | 52894737411 | b920736 | **1640** | 518 | 632 | 526 |
  | 52897093164 | b02161d | 1419 | 431 | 666 | 533 |
  | 52901396621 | 09fe231 | 1216 | 548 | 463 | 334 |
  | 52902814117 | 0f2b832 | 1091 | - | 556 | 570 |
  | 52905047948 | b742159 | 1006 | 555 | 457 | 558 |
  | 52916446916 | 3f4d861 | 1022 | - | 512 | 535 |
  | 52917761484 | 580345b (#200) | 1311 | 696 | 679 | 565 |
  | 52922244571 | b3983fb | **1704** | 688 | 508 | 559 |

  Bold marks a median over the 1 500 ms budget. Intel ranges from 966
  to 1 704 ms with no step at any commit. It was over the budget twice
  before #198, #200 and #340 landed (1 606 and 1 640 ms at 71457e4 and
  b920736), and back at 1 006 to 1 311 ms between those runs and the
  failing one. Within one run, Intel's five starts spread by up to
  about 300 ms (52889418890: 1 436 to 1 666). The other three runners
  hold 330 to 720 ms throughout, and theirs did not move in the failing
  run either (688, 508 and 559). So the start did not regress; the
  budget does not hold on macos-15-intel's VM. No code is changed.
  The budget for that runner goes to a decision with these numbers.
  Local phase timing was not needed, as no step was found.
- 2026-12-31: decision 1022 (provisional). The budget is 1 500 ms
  everywhere except the macos-15-intel CI job, which sets
  `SHEM_CONSOLE_START_BUDGET_MS=2500` (a matrix include in
  `code/.github/workflows/console.yml`).
  `test/system/tui/start-budget.ts` reads that variable, and the test
  never sniffs the runner. `test/unit/test-scripts.test.ts` checks
  the default and that only that job sets the override. Waiting on a
  CI run green on all four runners.
- 2026-12-31: closed on Console CI run 53018316841 (jdegoes/shem at 061bd50,
  after this ticket's fix reached 9ac501a): green on all eight jobs, test and
  properties on ubuntu-24.04, ubuntu-24.04-arm, macos-15 and macos-15-intel.
  Its test job on macos-15-intel passed with the Intel start budget.
