---
id: 294
title: "Golem: timers-pending and http-trigger-at set fixed leads where ticket 71's checks derive theirs"
state: open
kind: test
area: [provider-golem, tests]
assignee: unassigned
created: 2026-12-28
updated: 2026-12-28
decisions: [810]
resolution: null
closed_by: null
---

## Problem

Moved from ticket 143 (its scope split, the coordinator's ruling on
2026-12-28). Decision 810 set ticket 71's timer checks' leads from
their steps' bounds on every provider. The same fixed-lead shape is in
two Golem checks outside ticket 71, left as they were:

- `scripts/timers-pending.mjs` cancels a timer 15 s ahead
  (`timers-pending-cancelled`).
- `scripts/http-trigger-at.mjs` keeps calls 12 s ahead and gives runs
  a fixed 25 s.

Unverified: neither has been seen failing. Under load, the steps before
a cancel or a listing could take longer than the lead, and the timer
would fire first, as T71-CF1's did (ticket 143).

## Expected

Each lead is set from the bounds of the steps that must finish before
the time, term by term from their sources, or the check uses a time
those steps cannot reach (an hour ahead) where it waits past nothing.
Each wait past the time has a derived deadline.

## Plan

Read each check's steps and their bounds, as decision 810 did for
ticket 71's checks. Listing and cancel steps take timers an hour
ahead. Checks that wait past the time take two step bounds ahead, and
assert that the steps ended before the time.

## Done when

Both checks set their leads from derived bounds, a hand break of each
(a cancel that does not cancel) is still caught, and Golem's parts that
run them pass.
