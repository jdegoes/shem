---
id: 616
title: "Golem: in the pool part on F4's tree, 45 of 64 fnlatch calls never reach their latch within 180 s"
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

## Not yet known

It is not yet known whether F4's change causes this. Main's pool part
passed `inbox-per-call` on 2027-01-01 (controls pool-490 and g481 p1),
but under a lighter load. F4 changes the path a pooled worker's calls
take (the function table), and `fnlatch`'s note writes go by that path.
So the failure may be F4's own, and it would then hold F4's landing.

## Evidence

- `code/shem-golem/evidence/ticket-616/f4-pool-control.out.gz`: the
  pool part's output.
- The server log (3.7 GB) is kept outside the tree, at
  `/Users/john/.tmp/t126-logs/t489/f4-rr/control-pool-deleted-worker-call-hangs-server.log`.

## Next

1. Run the pool part on main and on F4's tree, one after the other,
   under the suite lock.
2. If only F4 fails, find where its pooled worker's write stops, and fix
   it in F4 before F4 lands.
3. If both fail, this is main's failure, under load, and F4 names it as
   known.
