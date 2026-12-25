---
id: 139
title: A pool inbox shared by a frozen call and a live one slowed until both were fenced
state: closed
kind: bug
area: [provider-golem]
assignee: agent (ticket 127 session)
created: 2026-12-24
updated: 2026-12-25
decisions: [719, 774]
resolution: fixed
closed_by: 9fec3ccf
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

## Resolution

The cause was Shem's traced-only slow-poll diagnostic, not ticket 81's
bound and not the shared inbox.

- **What the log shows.** In r2's server log
  (`evidence-139/server.log.gz`), router `2ba8b023` asked Golem at
  04:13:41.17 to make `ShemLog("poll-slow-1s")`. Its next event came
  20 s later, at 04:14:01.07, once Golem had made the agent. The other
  router did the same for `poll-slow-2s` at 04:13:42.72. Making an
  agent is a host call that holds the router's whole instance. So
  neither router polled for about 20 s, both callers' leases lapsed
  after `CALLER_LEASE` (10 s), and the inbox fenced both calls as
  interrupted. The polls of 4 s and 8 s that followed were the next
  logs, `poll-slow-4s` and `poll-slow-8s`, being made in turn.
- **The control.** `mid-call.mjs` now puts both calls in one pool
  inbox and one claim agent (traced only: `x-shem-test-handle`). On
  ticket 81's code without the fix (run mc-b1), and on the code before
  ticket 81 (run mc-c1, where MC-1 fails as it must with no bound),
  MC-2's live call was kept. Ticket 81 was not reopened.
- **The fix (decision 774).** A router keeps its slow polls in memory
  and writes them only once its call's end is in (`keepSlowPolls`).
  `golem-server.mjs` makes the logs after its deploy. A first fix,
  which wrote only into a log already there, passed once (mc-d1) and
  then failed (mc-d2). On a slow server that write still cost about
  1 s of host calls on the poll path, so polls came 4 s to 7 s apart
  and MC-1's loss was seen at 72 s, not by 70.5 s.
- **The check.** MC-3 makes a poll slow and checks that each slow poll
  the logs keep for that inbox was written no sooner than the end's
  poll was asked. The live mutant `poll-slow-mid-call` was caught in
  its words.
- **The 0.8 s to 1.6 s polls with one call** (the mutant run) each
  came just before that router's own `pollSlow` write, which made its
  next poll slower. They also fell in server-wide slow stretches,
  where every agent but the frozen worker advanced about once every
  220 ms. A CPU-busy guest does not cause those stretches:
  `scripts/spin-starve.mjs` (no Shem code, run ss3) found no
  starvation. Beside a 60 s spin, no 250 ms sleep was over 1 s late,
  and a fresh agent answered in 160 ms. SQLite does not explain them
  either, since that run logged no slow statement. They are left with
  ticket 153.
- **Other paths** where a router can make an agent while it holds a
  call (`wakeProducer`, `forkFailed`) are ticket 145. No G-entry: the
  hold was Shem's own call.

Runs (logs in `/Users/john/.tmp/t127/`): mc-b1, mc-c1, mc-d1, mc-d2,
mc-d3, mc-psm, mc-e1, mc-e2, mc-e3, and ss3.
