---
id: 418
title: "Console tests: the TUI's median start is over its 1 500 ms budget on Intel CI"
state: open
kind: bug
area: [console, tests, console-tui]
assignee: the TUI host agent (console-tui-host)
created: 2026-12-31
updated: 2026-12-31
decisions: [916]
resolution: null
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
