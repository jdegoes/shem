---
id: 426
title: "Console TUI: at 80×24 the Overview's Version heading sits on the card's last row with its content cut off"
state: closed
kind: bug
area: [console-tui]
assignee: console-tui-host
created: 2026-12-31
updated: 2026-12-31
decisions: [1110, 1111, 1112, 1122]
resolution: fixed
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
- 2026-12-31: the guide left the choice open, so decision 1112 records
  it: the card scrolls with a cue, and nothing folds. While more of the
  view is below, the panel's last row says `↓ more below`. No window
  ends on a heading (a card's title or the gap above it): it moves
  below the cue with its content. On the last focus stop, the view
  shows its end, so Version is reached off loopback too
  (`windowOf` in `src/tui/overview.ts`; the cue's copy is
  `copy.tui.overview.moreBelow`).
- 2026-12-31: the test first. `fit.frames.ts` now checks, for Overview
  at every fit size and colour mode, that the last row drawn in the
  panel (the cue aside) is no heading. Before the fix it failed on
  main c4bdf58a3's frame at 80×24 in all three modes (256, 16 and
  NO_COLOR; 43 passed, 3 failed), each with "a heading cut off at the
  panel's foot", the last row being `─ Version ───`. With the fix, all
  46 pass.
- 2026-12-31: one snapshot changed, "Overview at 80×24 in 256 colours",
  reviewed row by row. Of its rows, only the panel's last changed:
  `│ ─ Version ─…─  │` became `│  ↓ more below …│`. The blank gap above
  it and every other row are the same, and no other snapshot changed.
  Also added: `test/unit/tui/overview-window.test.ts`, which checks the
  window's laws over every view of one to four cards (none to two
  lines each) in three to eight rows, every stop, last or not, with a
  coverage check on its four shapes (cue, end, trimmed, scrolled). The
  80×24 frame test in `overview.frames.ts` now asserts the cue at the
  foot first and, on Restart, the end with Version and no cue. The
  guide (§2 Overview, "The window"), Shem's guide, the website's CLI
  page and README.md say the same.
- 2026-12-31: on the mac, at nice 18, on c4bdf58a3 with this fix:
  `npm test` exited 0 (unit, integration, web, tui, parity and
  acceptance), and `npm run properties` exited 0, the tui timing tier
  passing in 23 s. The website's `npm test` exited 0 with 0 broken
  links, and markdownlint is clean. Closed.
