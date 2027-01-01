---
id: 557
title: "Console web: the budget bars say when a prompt is at its limit, and their tracks line up"
state: open
kind: bug
area: [console-web]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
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
