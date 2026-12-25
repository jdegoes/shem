---
id: 139
title: A pool inbox shared by a frozen call and a live one slowed until both were fenced
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-24
decisions: [719]
resolution: null
closed_by: null
---

## Problem

Run r2 of `scripts/mid-call.mjs` (ticket 81, 2026-12-24, Golem 1.6.5)
failed. Its two calls landed in one pool inbox, `pool-3-5`: `fnfreeze`,
whose worker spins in its own code for 108 s, and `fnsleep`, a live
80 s call. Both routers answered 409 `{"interrupted":true}` after
about 74 s. MC-1 expected `Unconfirmed` at the mid-call bound, and MC-2
expected 200.

What Golem's log shows:

- Until 17 s into the calls, `pool-3-5` went idle about every 260 ms,
  between its routers' polls.
- From about 04:13:33 it stayed busy for stretches of 5 s to 17 s.
  Its routers' polls took over 1 s (ShemLog `poll-slow-1s`, 04:13:41),
  then 4 s (04:14:12), then 8 s (04:14:27).

In runs r1 and r3 the two calls were in separate pool inboxes. Each
inbox went idle about four times a second for the whole call, and both
checks' verdicts were right.

The mutant run (`mid-call-unbounded`, `/Users/john/.tmp/t127/mc-mut.log`)
gives a second data point. The frozen call had its pool inbox to itself
(`pool-3-11`), and the mutant never takes its worker for lost. In the
router's trace, polls 171, 242 and 312 (at 50 s, 73 s and 95 s) each
took 0.8 s to 1.6 s. So a pool inbox slows while a call it holds is
frozen, without ticket 81's loss path and without a second call. It did
not slow enough there for a lease to lapse.

Inference, not verified: an inbox that judges polls spaced 10 s apart
finds its caller's lease lapsed and fences the call as interrupted,
which fits both ends. Why the inbox slowed is not known. It could be
the frozen worker, the two calls together, the machine's load (1-minute
average 11 to 17 on 32 cores), or ticket 81's change, which writes the
inbox's state at each lease read. A rerun passing does not clear it.

Evidence: `/Users/john/.tmp/t127/evidence-139/` holds the check's log
(`mc-r2.log`), Golem's server log (`server.log.gz`), and load and RSS
samples.

## Expected

A live call's verdict does not depend on which other call shares its
pool inbox. A frozen call ends at the mid-call bound, and a live one
runs to its end.

## Plan

Reproduce with both calls placed in one pool inbox, on ticket 81's code
and on the code before it, so the inbox's slowdown is pinned to its
cause before anything is changed.

## Done when

- The cause is named from a repro, with the control.
- If the cause is Shem's, it is fixed, and a check that shares one pool
  inbox between a frozen call and a live one passes, with a mutant
  caught.
- If the cause is Golem's, a G-entry is written for John and not sent.
