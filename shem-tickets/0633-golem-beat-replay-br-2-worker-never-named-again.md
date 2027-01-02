---
id: 633
title: "Golem: a worker slot's frozen call ended past the mid-call bound forgets its worker's incarnation, so the slot's next call is refused and held 180 s (BR-2)"
state: open
kind: bug
area: [provider-golem, tests]
assignee: agent-aaa7914e7a311b36e
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 118 F4's retake (`f4-rr3`, tree 2ac3f434e, under the suite
lock) failed its latency control, so the take recorded no sets. One of
its two failures was:

> not ok - BR-2 after-join: br2-1798882890 x-shem-test-beat-hold:
> after-join;'s worker never named in its TriggerLog within 153000 ms,
> its call unanswered

Ticket 485 fixed this message's cause (decision 1088): a first call
answered 503 NotStarted, ran false, and was never sent again. This time
the output has no "not started ... sent again" line for BR-2. Golem's
log shows the TriggerLog agent `br2-1798882890 ...` was made at
09:51:39.99, its init stored, and its connections dropped at
09:51:40.00. Within the 153 s that followed, no record named the
worker. The server was at about 40 GiB RSS by then (`golem-server:
RSS by check`: await-watch 17.3 to 37.9 GiB, mid-call 37.9 to
40.8 GiB). Whether the call was ever delivered to a worker is not yet
read from the log; that is the first step.

The other failure, in await-watch-reuse, is 1 of 64 calls answered 409
`{"interrupted":true}`. That is ticket 616's shape (a router at work
past its caller lease has its call fenced), unverified for this call.

## Found (from the kept log, 2027-01-02)

Shem's, not Golem's. The order, all from
`f4-rr3-latency-server.log.gz`:

1. 09:48:12 to 09:48:14: mid-call's `mc-1798882890-avf` (an actor's
   call of the freezing function) claims worker slot 0 of
   `wpool-3-5` (`wClaim`). Its worker, `w-3-5-0`, begins the run
   (`wBegin`, run `fa4aca50`), and the slot records the worker's
   incarnation (`winc`).
2. The run blocks its worker's event loop, as mid-call means it to.
3. 09:49:24: the slot's watch (`wWatch`) finds the actor's call silent
   past `MID_CALL_BOUND` and ends it Unconfirmed: a send to the
   `ShemActvia` of `mc-...-avf`. It ends it through
   `endWorkerCall(i, unconfirmedExit(...), undefined)`
   (`src/shem-golem.ts`, the watch's `silent >= MID_CALL_BOUND` branch).
   `freedSlot` then keeps slot 0 on the same worker name (`r` 0) at a
   risen generation, but with no `winc`: the slot forgets the
   incarnation of a worker that is still there.
4. 09:50:03: the frozen run ends. Its `wDone` is refused as stale by
   `wpool-3-5` (ShemLog `worker-stale`, 09:50:04), rightly.
5. 09:51:40.58: BR-2's call (`br2-1798882890`, through `actvia`)
   claims slot 0. The claim carries `winc` "", and the sender fires
   `run` at `w-3-5-0`.
6. 09:51:40.70 to .72: `w-3-5-0`, which has run before (`last` set),
   refuses it in 23 ms: "incarnation: addressed to a worker not yet
   heard of, and this one has run". It names this in ShemLog
   `worker-stale` and tells the slot `wSeen`.
7. 09:51:40.72: `wSeen` does nothing (no call made). For a call not
   begun it ends the call only if the call's `winc` is not "" and
   differs. With "", the call stays claimed, unstarted, until the
   watch's `WORKER_BEGIN`, 180 s. BR-2's guard is 153 s, so BR-2 fails
   with its worker never named. Nothing ran, so no "not started, sent
   again".

The TriggerLog made at 09:51:39.99 is the check's own look
(`golem agent invoke TriggerLog(...) list` makes it), not the
worker's write.

Two defects, by this order:

- The watch's mid-call-bound end (step 3) forgets the incarnation of
  a worker that is there. The branch for a worker Golem no longer has
  passes `undefined` rightly, since a fresh one comes. This one should
  keep `w.winc`: the frozen run's late end is refused by its
  generation anyway.
- `wSeen` leaves a call that its worker refused unstarted for
  `WORKER_BEGIN`. A refused run ran nothing, so the call should end
  NotStarted at once, and its caller then sends it again (decision
  635).

## Plan

1. Force the order on a throwaway server: an actor's call of the
   freezing function past `MID_CALL_BOUND` on a one-slot pool, then a
   second call on the same slot. Both must answer. On main the second
   is held 180 s.
2. Fix both defects, each with a mutant that the forced order catches:
   `watch-forgets-incarnation` (the `undefined` put back) and
   `seen-unheard-ignored` (`wSeen`'s condition as before).
3. Land on the rows the change reaches: the provider's build and gates,
   and the forced-order check and beat-replay through the runner.

## Evidence

- `code/shem-golem/evidence/ticket-633/f4-rr3-latency.out.gz`: the
  latency control's output.
- `code/shem-golem/evidence/ticket-633/f4-rr3-latency-server.log.gz`:
  Golem's server log for that run.

## Log

- 2027-01-02: filed by agent-aaa7914e7a311b36e from F4's `f4-rr3`
  retake, whose latency control failed.
- 2027-01-02: the kept log read (the coordinator's word: offline, then
  forced by order). BR-2's call was refused by a worker whose slot had
  forgotten its incarnation after mid-call's frozen call was ended past
  the mid-call bound, and `wSeen` left it held for `WORKER_BEGIN`.
  Found above.
- 2027-01-02: await-watch-reuse's 409 in the same run (call 36,
  `aw-reuse-1798882980-36`). The log does not show it as 604's or 616's
  path. Its run, `fa40900e` on `w-3-6-4`, claimed its slot at
  09:47:01. Its `add` came at 09:47:12.98, and its 3 s nap took until
  09:47:26 under load. It ended normally, sending `letGo` to `pool-3-6`
  at 09:47:26.8, with success stored at 09:47:27.15. The worker made
  no `lease` read, and the window logs no interrupt, whereas 616's path
  is a lease read and then the run ended. So the 409 was answered on
  the router's side, not by a cut of the run, and Golem's log does not
  name which router answered call 36. Left open here for the
  coordinator.
