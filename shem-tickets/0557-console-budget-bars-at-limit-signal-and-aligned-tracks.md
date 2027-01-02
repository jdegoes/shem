---
id: 557
title: "Console web: the budget bars say when a prompt is at its limit, and their tracks line up"
state: closed
kind: bug
area: [console-web]
assignee: console-budget-557
created: 2027-01-01
updated: 2027-01-02
decisions: [1290, 1292]
resolution: fixed
closed_by: console-budget-557
---

## Problem

The coordinator's check of ticket 551 (main 5e7b9639d), in the browser
at 1280 and 760, found two faults in the Agent tab's Budget card and
the Interrupt dialog:

1. A prompt at its limit is drawn like any other: "p-second 16 of 16
   steps" has no sign, in text, that it has reached the limit. Colour
   alone is not a signal.
2. The bars' tracks don't line up. At 1280 they are 316 and 311 px
   wide, because each value label's width sets where its track ends,
   so the bars cannot be compared by eye.

## Expected

- A prompt whose steps equal its limit says so in text, for example
  "16 of 16 steps · at limit", both in its bar's label and in the
  Interrupt dialog's SPEND row.
- The label sits in its own column: a grid across the rows, with the
  track at `1fr` and the value at `max-content`. Every track then
  starts and ends at the same x.

## Done when

- Fail-first:
  - a unit case over the label: a prompt at its limit reads "at
    limit", and one below it doesn't. It fails on main;
  - a web walk at 1280 and 760 asserts that every track's left and
    right edges are equal across the card's rows (layout-checks.ts),
    and that the at-limit row's label and the SPEND row carry "at
    limit". It fails on main, where the tracks are 316 and 311 px.
- Unit, integration, web and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.
- The Shem guide and the website's harnesses guide say what at limit
  shows.

## Log

- 2027-01-01: filed by the console lead from the coordinator's browser
  check of ticket 551. It is kept apart from 551, which stays closed.
- 2027-01-01: taken on branch `console-budget-557`, on top of 521's
  branch, since both edit layout-checks.ts. `stepsOf` adds
  "· at limit" once a prompt's steps reach the limit, and the Spend
  row joins prompts with a semicolon. The bars share one grid (`subgrid`:
  the handle at `max-content`, the track at `1fr`, the value at
  `max-content`), and `trackEdgesOf` in layout-checks.ts checks the
  tracks' edges (decision 1292).
- 2027-01-02: rebased onto main 7d0ec636d, after 521. Fail-first ran
  on that main with 557's tests, exit 1 each. In unit, 3 of 11 in
  harness-spend read "16 of 16 steps" where "16 of 16 steps · at
  limit" is expected: in the label, in the SPEND row, and in the
  two-prompt row. In web, actor-tabs.walk failed at both 1280 and
  760: the meters read "16 of 16 steps", p-second's label lacked "at
  limit", and the tracks didn't line up (at 1280, 837.5..1148.6
  against 839.0..1155.2; at 760, 280.5..628.6 against 282.0..635.2).
  The walk gathers these checks, so one run names every miss. With
  the fix: `--changed origin/main`, exit 0 (unit 646, integration
  167/11/30, web 134/1/4, tui, parity 30/1). Then
  `--properties --changed origin/main`, exit 0: Firefox and WebKit
  134/1/4 each, integration (full) 177/1/30, golem actor detail 3,
  and Cluster passed.
- 2027-01-02: rebased onto 8c6c54c16, which has a 1280 to 1289 row in
  BLOCKS. Both rows are kept. `--changed origin/main --tiers unit`,
  exit 0: unit 646. The rest of main's change is docs, so the runs
  above stand (decision 1203). Closed.
