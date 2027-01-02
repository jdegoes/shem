---
id: 568
title: "Console web: at 1280 the actor detail's \"More\" drops to a second line under its cut title"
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

The coordinator's browser check of ticket 550 (main 6b920a99e), at
1280 on cart's detail, found the head's "More ··· 2" on a second line,
under the title, which is cut with an ellipsis. The window has room
for both on one line.

No check covers this. Ticket 458's `headFitOf`
(`test/system/web/layout-checks.ts`) checks that the copy icon is on
the title's line and that "More" is on the action buttons' row. A row
that has dropped whole under the title passes both. Ticket 497's
checks are about the Invocations tab's tables and cards, not the head.

## Expected

At widths where the title, the copy icon, the action buttons and
"More" fit on one line, they are on one line, and the title is cut
only when they don't fit. When they don't fit, the design says which
gives way first. It is recorded in the Log, with a decision if it is
new.

## Done when

- Fail-first, on main: `headFitOf` also asserts that the actions row
  shares the title's line wherever the head is wide enough for both. A
  web walk at 1280 on cart's detail fails on main.
- A narrow case (760) keeps whatever the design says there.
- Unit, integration, web and parity pass through the runner
  (`--changed origin/main`), then `--properties --changed origin/main`.

## Log

- 2027-01-01: filed by the console lead from the coordinator's check of
  ticket 550. It is low priority. Neither 528 (the terminal's tab strip)
  nor 497's or 458's checks cover it.
