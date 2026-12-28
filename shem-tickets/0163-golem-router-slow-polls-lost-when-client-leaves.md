---
id: 163
title: A router's slow-poll traces may be lost when its client leaves before the call ends
state: closed
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-25
updated: 2026-12-28
decisions: [774, 814, 861]
resolution: fixed
closed_by: decision 861
---

## Problem

Ticket 139 keeps a poller's slow polls in memory (`slowPolls`, traced
only) and writes them into the logs `poll-slow-<k>s` once its call is
over (`keepSlowPolls`). Ticket 145's run wp2 (2026-12-25) found that
a router whose client leaves before its call ends is cancelled by
Golem before it can write what it kept. 145 moved the failures a
router meets onto a hand-off at once (decision 814, protocol 10). The
slow-poll traces, a diagnostic, still keep and write later, so a pour
or other call whose client leaves first may lose them. Inference, not
checked live.

## Done when

The slow-poll traces of a call whose client leaves first reach their
log, or are shown to, checked live with a mutant.

## Measured

MC-11 (`scripts/mid-call.mjs`) makes the case live. A router's call of
`fnsleep` (12 s) has a poll made slow (its inbox held 2.5 s), and once
the inbox has run a poll after the slow one, the client leaves. Run
`mc11e` on main (750fd8e0, 2026-12-28, in the suite lock) failed:

The run's lines, as it printed them:

- "MC-11's client left 3187 ms in (the slow poll's inbox ran no poll
  for 2622 ms)"
- "MC-11's call: its slot freed: its router closed it after its end;
  its client heard AbortError"
- "not ok - MC-11 a router's slow poll reaches its log when its client
  leaves before the call ends: the slow poll was lost when its client
  left (its slot freed: its router closed it after its end): no poll of
  pool-3-12 is in a log `poll-slow-<k>s`"

So the inference holds: a slow poll kept to write at the call's end is
lost when the client leaves first. This failure is the shown case the
protocol bump needed.

## Fixed

Decision 861, Golem's protocol 13. A router hands each slow poll to a
sender as it answers, through the sender's new `keepSlow`, by an awaited
call forked aside, as `heldFailed` hands off a failure (decision 814).
The sender writes it into `poll-slow-<k>s`. The router keeps nothing to
write later. MC-3 is MC-11's control, its client staying: the call
answers and its slow poll reaches its log. Live mutant
`poll-slow-kept-for-later` restores the keep for later, and MC-11
catches it.

## Log

- 2026-12-25: filed from ticket 145's run wp2.
- 2026-12-28: MC-11 written and run on main: it fails (above). Fixed
  (decision 861, protocol 13); the mutant's exact set is recorded in
  the landing's lock.
