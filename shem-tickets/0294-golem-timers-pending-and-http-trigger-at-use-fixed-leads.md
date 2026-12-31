---
id: 294
title: "Golem: timers-pending and http-trigger-at set fixed leads where ticket 71's checks derive theirs"
state: closed
kind: test
area: [provider-golem, tests]
assignee: unassigned
created: 2026-12-28
updated: 2026-12-28
decisions: [810, 1058]
resolution: fixed
closed_by: decision 1058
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

## Measured

A probe on main (`p294c`, 2026-12-28, one throwaway Golem server, in
the suite lock) ran five copies of the two scripts:

- `http-trigger-at.mjs` as it is: every check passed.
- Its triggers kept for a time already past: every check passed.
- Its early look made 8 s late, as a loaded machine makes it:
  `router-fn-trigger-at`, `router-actor-trigger-at` and
  `router-actor-trigger-at-provider` failed with "ran -1218 ms before
  its time" (and -259, -945). Each run came after its time, but the
  check saw it on a look it made late, and called it early. So the
  check judged by when it looked, not by when the call ran.
- `timers-pending-cancelled` alone, and with 16 s between its keep and
  its cancel: both passed (its 15 s lead was not reached, but nothing
  derived it).

## Fixed

Decision 1058. In `scripts/http-trigger-at.mjs` no source bounds a
keep's request end to end (`REQUEST_BUDGET` bounds only a router's
start of its call), so the keep, like every request there, has no
deadline of its own: it is the hang guard's. Each kept call is due the
hang guard (`HANG_GUARD`, 4 minutes) ahead. Its keep, made first with
nothing printed until it ends, is the one step before its time, so a
keep still running then has hung, and the check says so.
A run counts as early only by the time it recorded (`at`), and is waited
for with no deadline of its own, under `test.sh`'s hang guard plus the
lead (`--waits`). The three calls are kept together, so the script waits
one lead. In `scripts/timers-pending.mjs` the cancelled call is due an
hour ahead and never waited past: `timers.mjs`'s `golem-timers-fn`
checks that a cancelled call never runs. The fired call's run has no
deadline of its own either.

## Log

- 2026-12-28: filed from ticket 143's split.
- 2026-12-28: probed on main (above), fixed (decision 1058); the hand
  breaks (a cancel that finds no entry, `cancel-missed`; calls kept for
  their keep's start, not their time) are run by the landing in its
  lock.
