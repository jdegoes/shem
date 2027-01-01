---
id: 393
title: "Cluster: the close-frozen mutant refusal-skips-then went uncaught once on a busy machine"
state: closed
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-30
updated: 2027-01-01
decisions: [819, 874, 941]
resolution: fixed
closed_by: agent-459
---

## Problem

`test/close-frozen-mutants.mjs` (ticket 176) failed once in Cluster's `npm
test` with `not ok - cluster close-frozen mutant refusal-skips-then: not
caught, CB1 passed`. That was on ticket 383's tree, `effect` 4.1.2, with no
Cluster code changed, on 2026-12-30 while the machine ran Golem servers and
another session's suites. Run alone right after, the same script caught the
mutant three times in three (`node test/close-frozen-mutants.mjs`, exit 0 each
time). So CB1's catch of `refusal-skips-then` depends on timing. A mutant
check that can pass the mutant stops `npm test` for a reason that is not the
product's.

Unverified: whether the mutant's skipped `then` shows only when CB1's
deadline falls before the holder's refusal, which a slow machine moves.

It missed the same way, under the suite lock, in ticket 315's landing run
t315-land12 (2026-12-30). CB1 passed in 5 s, the other four mutants were
caught, and both controls passed. The mutant drops the `then()` of a wait
refused at ask past the close's deadline, so a borrower waiting to be given
the connection back never gives the lender its own back, and the lender
hangs in its pause. CB1 sees that only if a second borrower is queued behind
the refused wait:

- missed (t315-land12): every refusal came at ask (`wait`'s `closePast`
  branch), and CB1 ended within its bound. The logs are in
  `/Users/john/.tmp/t126-logs/t315-land12/cb1-evidence/missed/`.
- caught (an earlier run, one of 23 that caught it): CB1 failed after 13 s,
  its refusals coming from the wait's expiry timer. The log is in
  `/Users/john/.tmp/t126-logs/t315-land12/cb1-evidence/caught-7449/`.

Ticket 315 changed only where batches copy the package, not CB1 or the
close, so the gap predates it. Ticket 391, filed for the same fault from
t315-land12, was released unused: one fault, one ticket, and this one
reached main first.

## Plan

The coordinator's ruling (2026-12-30): CB1 tells the mutant by an event,
not a time. No margin is widened.

1. CB1 makes the second borrower's wait certain with a latch. The second
   borrower is queued behind the first wait before the deadline passes,
   and CB1 asserts that it was queued, in its own words, so a run where it
   was not fails rather than passes.
2. Check that the latch is needed: a mutant that removes it lets
   `refusal-skips-then` go uncaught.
3. Repeat the mutant script under load (beside a running suite) to show it
   catches the mutant every time, and run the close-frozen batch under the
   suite lock: all five mutants caught, both controls passing.

## Rank

Next in the landing chain, ahead of ticket 300: a check that catches a
mutant only by timing is close to vacuous.

## Done when

- `node test/close-frozen-mutants.mjs` catches `refusal-skips-then` in 20
  runs out of 20 beside another suite's run, and Cluster's `npm test` passes.
- The exception below retires, and its entry comes off the missed-mutant
  list.

## Known failure

Provisional, a named exception under decision 874 (the coordinator,
2026-12-30). While this ticket is open, a landing may pass with exactly
the line `not ok - cluster close-frozen mutant refusal-skips-then: not
caught, CB1 passed`, matched by its exact words. The judge still requires
both controls (CB1, CB2) passing unmutated and the batch's other four
mutants caught. A miss of any other mutant, or of this one in any other
check, still holds. The entry is in
`/Users/john/.tmp/t141-tools/cluster-missed-mutants.txt`, keyed to this
file by its exact name, and the judge refuses it once this ticket is no
longer open. Decision 941 records it.

## Log

- 2026-12-30: found by the agent on console-189 (ticket 383's checks):
  uncaught once, then caught 3 of 3 alone.
- 2026-12-30: missed again in t315-land12, under the suite lock. By the
  coordinator's ruling the latch fix is this ticket's work, ranked ahead of
  ticket 300. Ticket 315 lands under the exception above, and ticket 391
  was released unused.
- 2027-01-01: fixed in ticket 457 by agent-459. CB1 now puts a borrower
  in the path by a handshake: urgent work the check asks is lent the
  connection, and its pause is held (the provider's `borrowerPause` hook)
  until the close's deadline has passed (`closeStep` "deadline passed"),
  so its wait to give the connection back is refused as it is asked. A
  control requires the path reached. The fail-first and runs are in
  ticket 457's log. With this ticket closed, decision 941's exception
  for this miss no longer applies.
