---
id: 616
title: "Golem: in the pool part on F4's tree, 45 of 64 fnlatch calls never reach their latch within 180 s: a router at work past its caller lease has its call fenced"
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

Ticket 118's F4 (the function table) took a receipt-retention mutant
take at 68ffe1ceb, F4's squashed landing commit. The take ran the pool
part without a mutant as its control, and the control failed, so it
recorded no sets (ticket 489's rule).

`inbox-per-call` warms the pool with 64 `fnlatch` calls. Each one writes
`<note>-callee`, then makes a Golem promise and writes its id to
`<note>-latch`. Of the 64, 19 reached their latch. The other 45 wrote
their callee note and never wrote their latch note within
`LATCHED_BOUND` (180,000 ms):

- `inbox-per-call`: "ipw-1798873669-1 on its latch: not within
  180000 ms". It failed with 64 latches held and 19 released after it.
- The parts that follow failed because those calls still held their
  workers and slots. `slot-stale`, `slot-exhausted` and `slot-leak`
  each found "9 slots still held 60000 ms on". `pool-workers-held` got
  503 with "every one of its provider's 64 function workers is in use".
  `timers-pending` went 5 minutes without progress and was stopped as
  hung.

The server kept answering:

- The check polled `ipw-1798873669-1-latch` from 07:09:28Z and was
  answered every time.
- The note was made at 07:09:33Z, from that first poll.
- Its callee note was written at 07:08:15Z.
- Nothing wrote the latch note afterwards.

That is unlike ticket 327, where the server stops answering, and unlike
ticket 452 (closed), where a poll was answered 409.

The run's load averaged 14.4 to 94.9 over one minute, with a mean of
34.6. Peak RSS was 47.9 GiB of 128 GiB.

## Found: the calls' runs were interrupted before their latch

Traced from the kept server log on 2027-01-02 (the coordinator asked for
the last step each stuck call reached). Calls 1, 21, 37, 44 and 47 were
followed, all of them with their callee's reply in `ShemInbox("pool-3-1")`,
together with their workers w-3-0-3, w-3-0-7, w-3-1-7, w-3-2-0 and
w-3-2-3. The released workers w-3-2-4 and w-3-7-7 were the comparison.
All 64 calls' notes were tabled.

- **No stuck worker ever wrote its latch note.** For the 19 released
  calls, the worker's write made the latch note, between 07:08:22Z and
  07:09:31Z, and the check needed one get. For the 45 stuck calls, only
  the check's first get made it: at 07:09:33Z for call 1, and between
  07:12:34Z and 07:12:46Z for the rest, since the check polls in order.
  Nothing was pending or queued at the note: it ran only its init, the
  check's gets and the creator's `touch`.
- **Each stuck worker's run ended after its callee write.** Each one
  claimed a reply slot, sent the write through a `ShemSender` and took
  from the slot. Then it called `complete_promise` twice within
  milliseconds and went idle. The two calls are the run's end path after
  `Fiber.await(running)`: `releaseOne(own, cancelOf)`, then `releaseOwn`
  completing the callee write's own promise, which was still pending. It
  never made the third `create_promise`, the one `latchedOn` needs. A
  released worker went on to claim a second inbox and make that promise.
  A normal run end makes one `complete_promise`.
- **Every callee note answered.** All 64 ran their write, sent `finish`
  and `letGo` to their inbox, and completed their worker's promise, the
  stuck calls' between 07:08:27Z and 07:09:27Z. So each stuck run was
  interrupted while its callee write was still under way.
- **The interrupt came about 40 s after the POSTs.** The 64
  `POST /fn/fnlatch` went out between 07:07:57Z and 07:08:10Z. The stuck
  runs ended between 07:08:46Z and 07:09:11Z. This was first read as the
  router's `REQUEST_BUDGET` (40 s); the repro below refutes that.
  w-3-0-7 read its caller's lease at 07:09:11.03Z, and its run ended at
  07:09:11.27Z. Under this load a callee write took 20 to 60 s (the
  note's delivery 20 s late, its answer 16 s after that).
- **Which watch branch fired is inferred.** The run ends followed lease
  reads, so they are read as the run watch finding the lease fenced.
  Golem's log does not record what a lease read answered, so that branch
  cannot be told apart from the watch finding its reader gone. Either
  way it is main's path: the run watch, then the run interrupted,
  decision 514's contract and ticket 452's 409.
- **F4's table does not run on this path.** `fnlatch` is not keyed, so
  it has no `stopOf` and no stopper, and no table agent completed any
  promise in the run. The slow part was the actor delivery (the creator,
  the sender, the note), which F4 does not change. Runs began 0 to 12 s
  after their POSTs.

## Found: not the budget; a busy router's caller lease lapses

Two order-forced repros on throwaway servers, with no load, each under
the check of the coordinator's release rule: every pool inbox slot
(`pool-3-0` to `15`, `slots`) and every worker slot (`wpool-3-0` to `7`,
`workers`) the call claimed is free within 60 s of its answer.

- **The router's budget does not cut a running call.** On main
  (a3e000719), `fnvia` with its worker's awaited `fnsleep` taking 90 s
  answered 200 after 91 s, not 409 at 40 s (`REQUEST_BUDGET` bounds the
  call's start, not the call), and released everything 1.7 s after its
  answer. The 5 s control answered 200. The actor path (`fngatewait`, a
  `Gate` held 90 s, on d38c32ac0) answered 200 after 92 s too, with its
  one held slot freed 1.3 s after. So the 40 s match was coincidence,
  and the budget was wrongly named as the cause.
- **A router at work past its lease has its call fenced, on main.** A
  repro-only hook, in the function route's router (not landed:
  `lease-lapse-hook-patch.py.txt`), lets the first poll through, which
  arms the slot's watch and lease. It then holds the next poll 20 s,
  with a host call (a metadata read) every 250 ms meanwhile: a router
  that is alive and at work but does not poll, as the stuck calls'
  routers were under load. `fnvia` sleeps 30 s. The check read the
  slot's `held` about every second. On 604's base (378a418e4), the
  router polled at 0.6 s and never again. Its slot showed the call
  fenced from 11.1 s, 10.5 s after that poll (the 10 s
  `CALLER_LEASE`). The call answered 409 `{"interrupted":true}` at
  20.9 s, when the router polled again: its worker's run was stopped,
  the stuck calls' shape. Every slot and worker was free 3.7 s after
  the answer.
- **604 (f8f621dd5, decision 1409) does not keep it yet.** The same
  case on 604's tree was fenced from 10.9 s, 10.3 s after the last poll,
  and answered 409 at 20.8 s. No sample showed `readerSeen`: the
  router's work never renewed its lease. This agrees with a19f's first
  live run of LS-8, where the busy router was fenced with no renewal
  (likely cause: a running ephemeral router's oplog is not readable
  until it stops). So the repro cannot yet say that 604 fixes 616. It
  says that 604's mechanism does not work on this path yet. Everything
  was free 4.2 s after the answer.
- **Nothing leaks on one call.** Both trees freed every slot and worker
  they claimed, on the control and on the forced case. So the pool
  part's 9 slots still held 60 s on, and `pool-workers-held`'s 503,
  need no ticket of their own: they are the 45 interrupted calls'
  latches, which the check never released.

So 616 is 604's kind: a live router whose polls come late is judged
gone, and its call fenced. `inbox-per-call` then waits 180 s for
latches that can no longer come, and the latches it never released hold
the pool for the checks after it.

## Evidence

- `code/shem-golem/evidence/ticket-616/f4-pool-control.out.gz`: the
  pool part's output.
- `budget-repro-main.out.gz`: the budget repro on main (function path).
- `lease-lapse-base.out.gz` and `lease-lapse-604.out.gz`: the
  lease-lapse repro on 604's base and on 604, with each slot sample;
  `lease-lapse-base-server.log.gz` and `lease-lapse-604-server.log.gz`,
  their server logs.
- `lease-lapse-repro.mjs.txt` and `lease-lapse-hook-patch.py.txt`: the
  repro and its router hook, kept as text (neither is landed).
- The server log (3.7 GB) is kept outside the tree, at
  `/Users/john/.tmp/t126-logs/t489/f4-rr/control-pool-deleted-worker-call-hangs-server.log`.
  The trace's extracts are in `/Users/john/.tmp/t126-logs/t616-trace/`.

## Next

1. 616 closes when 604 lands with a mechanism that keeps this case: the
   lease-lapse repro (`x-shem-test-fn-busy`, the function route) is the
   function path's acceptance case for 604, beside LS-8 on the actor
   path, and 604 is told the result.
2. In the same landing, `inbox-per-call` stops waiting 180 s for
   latches that cannot come: each warm-up POST's answer is read, and a
   409 fails the check at once, naming the call.
3. F4 names this ticket as known, in the pool part only.

## Log

- 2027-01-02: filed (a3e000719) from F4's take f4-rr; traced (8a9a6b47a).
- 2027-01-02: the budget cause refuted by an order-forced repro on
  main, and the lease-lapse case reproduced on 604's base and on 604,
  both cut, 604's renewal unseen (the coordinator's plan).
