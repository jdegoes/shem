---
id: 448
title: "Console web: Connect's colour swatch covers the card's text, and its lede contradicts the list"
state: open
kind: bug
area: [console-web, console]
assignee: console-web-connect
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

The coordinator drove Connect on main 985319802, opened by `:connect`
over the shop seed, at 1440px and at 760px. The found card, the form
and `n` all work. Three defects showed at both widths:

1. **The swatch covers the text.** On the "local" saved card, the clay
   colour bar (about 26×56 px, at the card's left) is drawn on top of
   "local" and `http://127.0.0.1:…`. It hides the name's first letter
   and the URL's first characters.
2. **The lede contradicts the list.** The lede says "No connection is
   saved yet. Connect to the one found, or add one below.", while SAVED
   CONNECTIONS lists "local", "not used yet". Either the found
   connection is not saved, and so does not belong under Saved, or it
   is saved, and the first-run lede is wrong.
3. **Minor: the tags.** "local" and "this tab" are two separate pills
   with uneven padding, unlike the chips elsewhere.

The walk of #197 checks that cards keep off the pane and that nothing runs
past its card. It never checks the swatch against the card's own text,
nor the lede against the list.

## Expected

- The swatch has its own column; the card's text starts past it, and
  no text box meets the swatch's box.
- The lede and the list say the same thing. Which one is right follows
  from the project file. If the found connection is not in it, it is
  drawn under its own heading (found, not saved), and the first-run
  lede stands. If it is in the file, the lede is the one for saved
  connections. The choice is logged as a decision (block 980, #197's).
- The tags are drawn with the chip style the rest of the console uses,
  at equal padding.

## Plan

- Read the Connect view and the project file's model; pick the rule
  in item 2 by what the file holds, and log it.
- Lay the swatch out in its own grid column.
- After #197's agent's ticket 436, or before it if that one waits on a
  run.

## Done when

- **System** (`connect.walk.ts`), at every width the layout walk takes:
  - every text box of each saved and found card keeps off its swatch's
    box. This fails first on main 985319802 and its failure goes in the
    Log;
  - the lede matches the list: the first-run lede only when the saved
    list is empty, and the saved list's count agrees with the project
    file. This fails first on main 985319802;
  - the tags' computed padding equals the chip style's.
- **Unit**: the core's Connect screen gives the lede from the same
  count the list is drawn from, with a planted twin that reads another
  count and fails.
- Under decision 1126: unit, web and parity, plus the integration
  files that import the Connect screen.

## Log

- 2026-12-31: filed by the console's lead from the coordinator's drive
  of main 985319802 at 1440px and 760px. Assigned to #197's agent.
