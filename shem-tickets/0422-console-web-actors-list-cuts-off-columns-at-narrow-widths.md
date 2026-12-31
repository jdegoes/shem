---
id: 422
title: "Console web: the Actors list cuts off its right-hand columns at narrow widths, the sort column included"
state: open
kind: bug
area: [console-web]
assignee: console-web-list
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

Over the shop seed (87 actors) at 760×900, ticket 200's Actors list
runs past the card's right edge. VERSION is clipped, and LAST ACTIVITY
and OPEN are not visible at all. Nothing shows that the table scrolls
sideways. LAST ACTIVITY is the column the list is sorted by, so at
this width the list hides its own sort. At 1440×900 the same list is
fine: its rows fill the space down to the status bar ("showing 25 of
87"), and the cursor's row stays in view as the window slides (ticket
415). Found by the coordinator driving main 686c912bf in Chromium.

## Expected

At any width the web supports, every column header that is drawn sits
wholly inside the list's card, and the sort column is always shown.
One of these, as the guide (`research/console-interaction-guide.md`)
decides:

- at narrow widths the list drops its low-value columns first (for
  example MODE, VERSION, OPEN, in the guide's order if it gives one)
  and always keeps STATUS, TYPE, KEY and the sort column; or
- the table scrolls sideways with a visible cue.

If the guide leaves the choice open, record it as a decision.

## Plan

- Read the guide's Actors list for column priority and narrow
  layouts, and how ticket 200's model names its columns.
- Keep the choice of columns in the host-free core where the terminal
  can share it; the web decides only what fits.

## Done when

- A web walk at 760 and 1119 px by 900 over the shop seed asserts that
  every visible header lies wholly inside the card and that the sort
  column is shown. It fails before the fix, with the failure recorded
  in the Log.
- The console's `npm test` and `npm run properties` pass, and the
  guide, the website and `README.md` match.

## Log

- 2026-12-31: filed from the coordinator's drive of ticket 415 on
  main 686c912bf; assigned to the #200 agent.
