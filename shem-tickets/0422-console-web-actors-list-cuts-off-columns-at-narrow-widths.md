---
id: 422
title: "Console web: the Actors list cuts off its right-hand columns at narrow widths, the sort column included"
state: closed
kind: bug
area: [console-web]
assignee: console-web-list
created: 2026-12-31
updated: 2026-12-31
decisions: [1016]
resolution: fixed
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
- 2026-12-31: the guide gave no column order, so decision 1016 sets
  one: drop rather than scroll sideways. Built-in columns go first
  (open, version, mode, last activity, turn), then the state columns
  added, the last first. Mark, status, type, key and the sort column
  always stay, and a note by the count names what went. The order was
  revised after the coordinator's review so a state column just asked
  for goes last. Core: `fitHeads`, `hiddenNote` and `besideHeads` in
  `src/core/screens.ts`, with unit tests of the order and the laws.
  Web: a fixed table fitted to the card's room. Beside the detail the
  sort column now stays too. The terminal's list draws its own four
  columns, which shrink and never drop.
- 2026-12-31: the walk in `test/system/web/shop.walk.ts`, at 760 and
  1119 by 900, failed before the fix at 760: "headers past the card
  [196, 744]: expected [ 'VERSION [679, 756]', 'LAST ACTIVITY ↓
  [756, 894]', …(2) ] to deeply equal []". 1119 passed then. After the
  fix it passes 2/2. It also adds `state.total`: at 1119 the column is
  drawn, and at 760 it cannot fit beside the columns that always stay,
  so the note names it. The actors-list walk's beside-the-detail test
  now accepts the note at 760 (11/11).
- 2026-12-31: the first `npm test` failed at the web tier on that
  walk (fixed as above). The website's `npm test` passed: 42 pages,
  0 broken links.
- 2026-12-31: merged main 72aeda789 (ticket 202). On the merged tree
  `npm test` exits 0 with every tier passed, and `npm run properties`
  exits 0 with every tier passed, golem actor detail included.
- 2026-12-31: the before-fix walk's output is kept in
  `code/shem-console/evidence/ticket-422/walk-422-before.log`.
- 2026-12-31: a combined `npm run properties` on main f85bec58d (221
  merged after 422) exited 0, with every tier passed: unit (full
  budgets), web timing, Firefox, WebKit, tui timing, integration (full),
  golem actor detail and web on Cluster. Its Golem server log is kept in
  `code/shem-console/evidence/ticket-221/golem-actor-detail-server-f85bec58d.log.gz`.
