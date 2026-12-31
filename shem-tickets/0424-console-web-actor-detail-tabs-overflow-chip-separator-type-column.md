---
id: 424
title: "Console web: the actor detail's tabs overflow, its status chip leads with a separator, and the list beside it cuts TYPE"
state: closed
kind: bug
area: [console-web]
assignee: console-web-detail
created: 2026-12-31
updated: 2026-12-31
decisions: [1108, 1109]
resolution: fixed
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
- 2026-12-31: items 1 and 2 fixed (decisions 1108 and 1109). The tab
  strip wraps onto a second row where the pane is too narrow, each tab
  kept on one line; the web's idle glyph is `◦`, so the chip reads
  `◦ idle · as inspected` (the terminal keeps `·`). Runs:
  `shop.walk.ts`'s new walk at 760, 1120 and 1440 by 900, the detail
  opened from all actors at the first row, failed before the fixes at
  all three widths: at 760 "the tab \"8 Agent\" at 695 to 752, outside
  the pane's 196 to 744" and "9 Events" at 758 to 820; at 1120 "7
  Graph", "8 Agent" and "9 Events" outside the pane's 653 to 1104; at
  1440 "9 Events" at 1395 to 1457, outside the pane's 833 to 1424; and
  at each width "the status chip \"· idle · as inspected\" starts with
  a separator". It passes after them.
- 2026-12-31: merged main 1804d4adc (ticket 422) and fixed item 3
  through 422's rule. TYPE's `want` in the core's heads is now its
  longest value among the rows read (at least its head's, 24 cells at
  most; the built-in 10 before any row), and `fitHeads` and
  `besideHeads` are unchanged. The web sets each column's width from
  its `want` on the table's `col` elements, whose `ch` is the cells'
  monospace one: the headers' `ch`, in the label face, was narrower,
  so a column of n cells held fewer than n characters. The split's own
  width overrides (type 9, turn 5, state 10) are gone, so beside the
  detail the same widths hold. The walk gained the TYPE check: beside
  the detail, a TYPE cell's text wider than its content box while the
  key column has at least that much to spare. Before the fix it failed
  at 1440 ("the TYPE \"shipment\" is cut by 3px while KEY has 95px to
  spare"); at 1120 the key had no room to give, and at 760 no list
  stands beside the detail. After it, all ten shop walks pass, 422's
  included, and a unit test checks TYPE's `want` over its shapes.
- 2026-12-31: the first two `npm test` runs after item 3 failed. Both
  were faults the change brought in, not flakes; both are fixed in
  c9efbf27e.
  - Run 1, on 28717b810: the build tier, exit 1. In
    `test/unit/actors-list.test.ts`, the new TYPE case: "error TS2345:
    Argument of type 'readonly { readonly key: string; readonly type:
    string; … }[]' is not assignable to parameter of type '{ … }[]'"
    and "The type 'readonly … []' is 'readonly' and cannot be assigned
    to the mutable type '… []'" (line 114, column 33). Cause: the case
    passed its readonly rows to the file's `loaded`, which takes a
    mutable array. Fix: it passes a copy, `[...rows]`.
  - Run 2, on 28717b810 with run 1's fix not yet committed: the
    integration tier, exit 1. In
    `test/integration/actors-list.test.ts`, "the Actors list over shem
    dev and the web backend > an actor created from the CLI waits
    behind 1 new · show while the cursor holds; n shows it":
    "TypeError: Cannot read properties of undefined (reading
    'length')" at `src/core/screens.ts:186:122`, in `typeWant`. Cause:
    the file's `read` draws the screen of the model as the bare view
    prints it. That print (`printable`, test/harness/logics.ts) cuts
    an array past 20 with a "… n more" string, and the string's
    missing `type` reached `typeWant`, the first code to read every
    row's type. Fix: `read` draws the screen of the printed rows that
    are objects. The core is unchanged, since a model of its schema
    holds no string rows.
  - Run 3, on c9efbf27e: `npm test` exited 0, every tier passed.
- 2026-12-31: closed. On c9efbf27e `npm run properties` exited 0
  with every tier passed (full budgets, Firefox, WebKit, the timing
  tiers and the golem actor detail); the website's `npm test` exited
  0 (42 pages, 0 broken links); `markdownlint .` exited 0. Squashed
  onto main 1804d4adc.
