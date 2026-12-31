---
id: 432
title: "Console web Events: the table cut off when narrow, sidebar counts that lag, and the rate's gap"
state: closed
kind: bug
area: [console-web, console]
assignee: console-web-events
created: 2026-12-31
updated: 2026-12-31
decisions: [1124, 1135, 1136]
resolution: fixed
closed_by: null
---

## Problem

The coordinator drove ticket 221's Events screen on main (f85bec58d) in
Chromium over the shop seed. The live tail works: creating an order
puts an `init` row for `order create:…` in the tail within 2 s, with the
filter bar, "showing 1 of 1 in the last minute" and Pause `p`. It found
three problems.

1. **When narrow, the Events table cuts its columns.** At 760 px wide,
   HANDLE is cut to "HA" and END is gone, with no cue. This is the bug
   ticket 422 fixed on the Actors list (decision 1016).
2. **The sidebar's counts lag the live tail.** At 1440, 2 s after the
   create showed in Events, the sidebar still said Actors 87 and order
   30. The page at 760 had already counted it (88 and 31).
3. **Nit:** "0 wires/s" runs straight into the Pause button with no gap.

## Expected

1. The Events table takes 422's rule: `fitHeads` and the note that
   names the hidden columns. TIME, ACTOR and WIRE always stay.
2. While Events is live, the sidebar's counts follow the same stream, or
   they show how old they are. Decide which and log it as a decision.
3. A gap from the frame's spacing tokens sits between the rate and
   Pause.

## Plan

- Reuse 422's `fitHeads` and its hidden-columns note in the core. Do not
  add a second copy for Events.
- For item 2, first find why the two pages differ: a poll's phase, or
  a count that the live stream never updates. Then decide.
- Part of #187 (the umbrella). Follows #221.

## Done when

- **System** (`test/system/web/`): a walk at 760, 1120 and 1440 by 900
  over the shop seed. At each width no Events cell is cut while another
  column has room to spare. TIME, ACTOR and WIRE are shown, and a
  hidden column is named. It fails before the fix, and its failure text
  goes in the Log.
- **System**: after a create, both the Events row and the sidebar's
  count for that type update within the budget the decision sets. If
  the decision is to show the counts' age instead, that age shows.
  Either way the walk fails before the fix.
- **System**: the rate and Pause have a gap of at least the spacing
  token, checked from their boxes.
- **Unit**: `fitHeads` over the Events heads keeps TIME, ACTOR and WIRE
  at every width the unit generators give.
- The Shem guide and the website say what Events does when narrow, per
  AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: filed by the console's lead from the coordinator's drive
  of 221 on main f85bec58d. Assigned to 221's agent, whose
  console-web-events block (1130 to 1139) now holds 221 and 432
  (decision 1124).
- 2026-12-31: before the fix, `test/system/web/events-shop.walk.ts`
  (Chromium, shop seed) failed, on 4032ef94c:
  - 760: "at 760px: columns past the card [196, 744]: TIME room 90
    widest 90; ACTOR room 276 widest 368 cut ["order create:…"]; WIRE
    room 30 widest 30; METHOD room 45 widest 45; HANDLE room 45 widest
    45; END room 23 widest 23: expected [ 'HANDLE', 'END' ] to deeply
    equal []".
  - Counts, at 1440: "the sidebar's order count is 33 2000 ms after the
    create, not 34 (the row showed at 440 ms)".
  - The gap: "the gap between the rate and Pause is 0px, under
    --space-5 (10px)".
  - Golem's age (added with decision 1136's guards, run with the
    sidebar's age view held back): "locator.waitFor: Timeout 30000ms
    exceeded", no age under Actors.
- 2026-12-31: the cause of the lag. The counts Query (`ActorCounts`)
  refreshes every 30 s, and only a write through the core, or
  `created` in the actor detail, invalidates it. Events never did, so
  each page lagged by its own refresh's phase, which is why the 760
  page had counted the create. Fixed by decision 1136: Events' stream
  has the counts read again on an `init` wire, at most once in 2 s,
  where the listing traits say a listing is cheap. Elsewhere the
  sidebar says the counts' age. `countsFollower` (counts-follow.ts) is
  the one copy, for ticket 433 too.
- 2026-12-31: the columns (decision 1135). A first try with fixed
  wants failed the walk at 1120 and 1440 ("TIME cut while ACTOR,
  METHOD, HANDLE, END has room": a head's `ch` is its label's smaller
  font). A second, with the widths on `col`, failed at 760 and 1120
  ("ACTOR cut while WIRE has room": WIRE's want of 7 kept room the
  shop's `init` does not use). The columns now take the widest cell
  drawn, capped. After the fix, the walk passes 6 of 6 and the events
  unit file 19 of 19 (fitHeads over the Events heads at every room,
  500 creates in a second making one read, both trait paths, the age
  note).
- 2026-12-31: a failed attempt, on the merge of main 65e3c827d. The
  website's `npm test` was started at the same time as the console's.
  The console's build rewrites `code/shem/dist`, and the website's
  prebuild, which reads that dist, exited 1 with ERR_MODULE_NOT_FOUND
  on `dist/src/shem/internal/function.js`. The agent's own scheduling,
  not a flake. It is rerun alone after the console's run. The schema
  check takes no lock, so the race failed midway rather than refusing
  at once: ticket 434.
- 2026-12-31: on the merge of main 65e3c827d, the console's `npm test`
  exited 0 (every tier; unit 517, integration 152, web 72 with
  `events-shop.walk.ts` 6 of 6, parity 26). The website's `npm test`,
  run alone, exited 0 (42 pages, 0 broken links). `npm run properties`
  exited 0 (every tier: Firefox and WebKit 72 each, integration (full)
  153, web on Cluster 3). Every Done when item ran. Closed.
