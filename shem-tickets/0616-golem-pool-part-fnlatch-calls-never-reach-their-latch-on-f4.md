---
id: 616
title: "Golem: in the pool part on F4's tree, 45 of 64 fnlatch calls never reach their latch within 180 s: the router's 40 s budget interrupts them first"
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

## Found: the router's budget interrupts the calls before their latch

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
- **The interrupt came after 40 s.** The 64 `POST /fn/fnlatch` went out
  between 07:07:57Z and 07:08:10Z. The stuck runs ended between 07:08:46Z
  and 07:09:11Z, 40 s after their POSTs: the router's `REQUEST_BUDGET`.
  w-3-0-7 read its caller's lease at 07:09:11.03Z, and its run ended at
  07:09:11.27Z. Under this load a callee write took 20 to 60 s (the
  note's delivery 20 s late, its answer 16 s after that).
- **Which watch branch fired is inferred.** The run ends followed lease
  reads, so they are read as the run watch finding the lease fenced.
  Golem's log does not record what a lease read answered, so that branch
  cannot be told apart from the watch finding its reader gone. Either
  way it is main's path: the router's budget, then the run watch, then
  the run interrupted. That is decision 514's contract and ticket 452's
  409.
- **F4's table does not run on this path.** `fnlatch` is not keyed, so
  it has no `stopOf` and no stopper, and no table agent completed any
  promise in the run. The slow part was the actor delivery (the creator,
  the sender, the note), which F4 does not change. Runs began 0 to 12 s
  after their POSTs.

`inbox-per-call` holds its 64 latch calls as router requests. Each
request ends after 40 s, so a call that is not on its latch by then is
interrupted by design. The check then waits 180 s for a latch that can
no longer come, and the latches it never released hold the pool for the
checks after it.

Not yet explained, and possibly separate: the 9 slots still held 60 s
after the last call, whose handles are `http-*` at generations 0 and 1,
and `pool-workers-held`'s 503.

## Evidence

- `code/shem-golem/evidence/ticket-616/f4-pool-control.out.gz`: the
  pool part's output.
- The server log (3.7 GB) is kept outside the tree, at
  `/Users/john/.tmp/t126-logs/t489/f4-rr/control-pool-deleted-worker-call-hangs-server.log`.
  The trace's extracts are in `/Users/john/.tmp/t126-logs/t616-trace/`.

## Next

1. On main, force it by order: one `POST /fn/fnlatch` whose callee
   write is held past `REQUEST_BUDGET`. It must end 409 interrupted
   before its latch, with no latch note written, under no load.
2. If it does, the fault is the check's. Its warm-up triggers the latch
   calls, which have no router budget, or reads each POST's answer and
   fails at once naming the 409.
3. F4 names this ticket as known.
