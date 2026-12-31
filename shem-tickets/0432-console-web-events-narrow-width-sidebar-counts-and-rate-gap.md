---
id: 432
title: "Console web Events: the table cut off when narrow, sidebar counts that lag, and the rate's gap"
state: open
kind: bug
area: [console-web, console]
assignee: console-web-events
created: 2026-12-31
updated: 2026-12-31
decisions: [1124]
resolution: null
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
