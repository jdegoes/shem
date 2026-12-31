---
id: 415
title: "Console web: the Actors list draws 12 rows and leaves the rest of the viewport blank"
state: closed
kind: bug
area: [console-web]
assignee: console-web-list
created: 2026-12-31
updated: 2026-12-31
decisions: [1015]
resolution: fixed
closed_by: null
---

## Problem

Over the shop seed (87 actors) at 1440×900, ticket 200's Actors list
says "showing 12 of 87 actors" and draws 12 rows, then empty space
with room for about 18 more. Nothing says how to see the rest: no
scroll, no paging, no "more" row. Found by the coordinator driving
main 580345bbc in Chromium.

## Expected

Either the list's window is sized from the viewport, so its rows fill
the space there is, or the list says how to see the rest (scroll, a
page, or a "more" row), or both. What the guide
(`research/console-interaction-guide.md`) says about the list's window
and paging decides which. Record the choice as a decision if the guide
leaves it open.

## Plan

- Read the guide's Actors list and how ticket 200's model picks its
  window.
- Fix the window or add the cue, in both hosts where the model is
  shared.

## Done when

- A web walk asserts that, with more rows to show than fit, the rows
  fill the viewport (and any cue is present) at 760, 1120, 1440 px.
  The walk fails before the fix.
- The console's `npm test` and `npm run properties` pass, and the
  guide and website match.

## Log

- 2026-12-31: filed from the coordinator's browser drive of ticket 200.
- 2026-12-31: fixed (decision 1015). The guide left the window open;
  it now says the web list fills its space and scrolls. The web gives
  the list a window of the viewport's whole height in rows; its card
  takes main's height (main a flex column, the split one grid row) and
  scrolls; the cursor's row is scrolled into view as it moves; the
  column field, bulk bar and note sit above the table. The core's
  window is unchanged, so the terminal keeps its own. Runs:
  `shop.walk.ts`'s new walk at 760, 1120 and 1440 by 900 failed before
  the fix at all three widths ("242.5px blank below the last row (12
  rows drawn of 87)") and passes after; the shop, Actors-list and frame
  walks 29 passed; `npm test` exit 0 (all six tiers), `npm run
  properties` exit 0 (all six tiers), the website's `npm test` exit 0.
- 2026-12-31: the before-fix walk's output is kept in
  `code/shem-console/evidence/ticket-415/walk-415-before.log`. Landed
  on main with `npm test` exit 0 on its merge with `a2b19c375`
  (`a5810f5a9`); the combined `npm run properties` with ticket 416 on
  main's tip follows.
- 2026-12-31: the combined `npm run properties` for tickets 415, 416
  and 202 on main `72aeda789` exited 0 on all seven tiers: unit (full
  budgets), web timing, web on Firefox, web on WebKit, tui timing,
  integration (full) and golem actor detail. Its throwaway Golem
  server's log is kept in
  `code/shem-console/evidence/ticket-202/golem-actor-detail-server-72aeda789.log.gz`.
