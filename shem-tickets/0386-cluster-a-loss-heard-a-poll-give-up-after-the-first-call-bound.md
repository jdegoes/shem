---
id: 386
title: "Cluster: a call whose start its caller had not heard is taken as lost up to a poll's give-up late"
state: closed
kind: bug
area: [provider-cluster]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-30
updated: 2026-12-31
decisions: [596]
resolution: fixed
closed_by: null
---

## Problem

`poll` in `src/shem-cluster.ts` races a poll against what is left of the
mid-call bound only once the call has started (`bounded.started()`).
That is decided when the poll is sent. Take a call that starts, and
whose runner then stops answering, before any poll answer tells the
caller it started. Its polls go out unbounded, each waiting for its
give-up (`POLL_GIVE_UP`, 15 s).

At the first-call bound (37 s under `shardingDefaults`), `startBound`'s
fence is refused, since the record is there, and the call counts as
started. By then the mid-call bound, counted from the first unanswered
poll's send, has long passed. Yet the poll then in flight ends only at
its own give-up, up to 15 s later, and only then is the loss answered.

Seen on 2026-12-30 in ticket 392's `test/spin-past-bound.ts` (SPB2: a
spin that never awaits, the caller's bound set to 15 s). A run where
the start was heard ended at 16.3 s. A run where it was not ended at
42.2 s. SPB2's bound allows for it:
`max(POLL_WAIT + BOUND, startBoundOf(undefined) + POLL_GIVE_UP)` plus
3 s of slack.

## Expected

Once the fence is refused, the caller hears the loss at once if the
mid-call bound has passed, or when it passes.

## Plan

- When the fence is refused, interrupt the poll in flight, or race it
  against the bound left.
- Then tighten SPB2's GONE_BY to the start-bound path without the
  give-up.

## Done when

- SPB2 passes with that bound on both paths. A check pins the
  start-not-heard path, for example a spin whose first turn holds the
  runner before any poll answer.

## Log

- 2026-12-30: filed with ticket 392; the coordinator ranked it after
  ticket 384.
- 2026-12-31: fixed on branch t386, stacked on t423 (agent ae3e45,
  moved from a823's chain by the coordinator; scope frozen). The plan's
  first step: `startBound`'s refused fence no longer leaves the call to
  the poll in flight (`Effect.never` in its race). It races the poll
  against the mid-call bound left, counted from the same `since` as
  `poll` (the send of the first poll of the chain, now taken in
  `polled` and given to both), and answers `unreached` when it passes,
  at once if it has.
  - `test/ticket386.ts` holds every poll for ever (the `holdPoll` hook),
    so the caller never hears the start, whatever the timing: T386-1
    (mid-call bound 6 s, so long past at the 37 s first-call bound: the
    call ends `Unconfirmed`, `ran: true`, its detail naming the bound,
    at 37.0 s, not before the first-call bound) and T386-2 (mid-call
    bound 45 s: refused at 37 s, it ends at 45.0 s, not before). Before
    the fix, with polls held, neither call ever ends.
  - `test/ticket386-mutants.mjs`: `fence-refused-waits` (the
    `Effect.never` put back) caught by T386-1 and T386-2, exactly ("the
    call had not ended").
  - The plan's second step, tightening SPB2's `GONE_BY`, is not done
    here: `test/spin-past-bound.ts` lives only on ticket 392's branches
    (t383, t392*, t405), not on main. Its bound can drop the give-up
    term (`startBoundOf(undefined) + POLL_GIVE_UP`) once both have
    landed, on whichever lands second; noted for 392.
