---
id: 426
title: "Console TUI: at 80×24 the Overview's Version heading sits on the card's last row with its content cut off"
state: open
kind: bug
area: [console-tui]
assignee: console-tui-host
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

In ticket 344's terminal Overview at 80×24 (the snapshot "Overview at
80×24 in 256 colours" in
`code/shem-console/test/system/tui/__snapshots__/fit.frames.ts.snap`,
main bc94e6174), the last section's heading "─ Version ─" is the card's
bottom row, and the section's content is cut off below it. Nothing
says there is more: no scroll cue, no "more" row. At the minimum size
the user cannot tell that anything follows. Found by the coordinator
reading the snapshot.

## Expected

At 80×24 and every larger size, no section heading is the last visible
row of the card without its content. One of these, as the guide
(`research/console-interaction-guide.md`) decides:

- the card scrolls and shows a cue when there is more below (as ticket
  415 did for the web's Actors list); or
- the empty-state sections (Status, Checks firing, Recent defects when
  there are none) fold to one line each, so Version fits at 80×24.

Record the choice as a decision if the guide leaves it open.

## Done when

- A frame assertion (in `fit.frames.ts` or `overview.frames.ts`) over
  every fit size checks that no section heading is the last visible row
  without its content. It fails on the current 80×24 frame, with the
  failure recorded in the Log, and passes after the fix.
- The snapshots that change are reviewed row by row, not regenerated
  wholesale, and the Log says what changed.
- The console's `npm test` and `npm run properties` pass (the tui
  timing tier included), and the guide, the website and `README.md`
  match.

## Log

- 2026-12-31: filed from the coordinator's reading of ticket 344's
  80×24 frame on main bc94e6174; assigned to the console-tui-host
  branch (ticket 344's agent), whose decisions 1112 to 1119 may cite
  it (decision 1122, in decision 1110's block).
