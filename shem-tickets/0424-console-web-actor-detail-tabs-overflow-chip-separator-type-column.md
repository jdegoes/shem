---
id: 424
title: "Console web: the actor detail's tabs overflow, its status chip leads with a separator, and the list beside it cuts TYPE"
state: open
kind: bug
area: [console-web]
assignee: console-web-detail
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

Found by the coordinator driving ticket 202's actor detail on main
72aeda789 in Chromium over the shop seed, at 1440 and 760 px:

1. The tab strip overflows with no cue. At 1440 the ninth tab reads "9
   Eve", cut at the pane's right edge; at 760 the Events tab is not
   visible at all, though the status bar names "9 Events".
2. The status chip reads "· idle · as inspected": it starts with a
   separator and nothing before it. Either a glyph or word is missing
   in front, or the leading separator should not be drawn.
3. The Actors list beside the detail cuts TYPE to "shipme…" while KEY
   has room to spare.

The rest held: the detail opens beside the list with its breadcrumb,
header, state and the "as inspected" note; History says it is not
served yet (S1, ticket 205); x, r, b and H send no request.

## Expected

1. Every tab is wholly inside the pane at every supported width: the
   strip wraps, or scrolls with a visible cue, as the guide
   (`research/console-interaction-guide.md`) decides.
2. The chip draws no leading separator: what precedes the first "·" is
   drawn, or the separator goes.
3. The list beside the detail sizes TYPE to its longest value before
   giving KEY its spare room. This builds on ticket 422's column
   fitting, so it lands after 422 and uses its rule rather than a
   second one.

Record a choice the guide leaves open as a decision.

## Done when

- A web walk at 760, 1120 and 1440 px by 900 over the shop seed
  asserts that every tab is wholly inside the pane, that the chip's
  text does not start with a separator, and that no TYPE value in the
  list beside the detail is cut while KEY has room. Each assertion
  fails before its fix, with the failure recorded in the Log.
- The console's `npm test` and `npm run properties` pass, and the
  guide, the website and `README.md` match.

## Log

- 2026-12-31: filed from the coordinator's drive of ticket 202 on main
  72aeda789; assigned to the console-web-detail branch (ticket 202's
  agent), whose decisions 1108 and 1109 may cite it (decision 1121,
  in decision 1100's block). Item 3 waits for ticket 422.
