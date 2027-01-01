---
id: 452
title: "Golem: in the pool part, a latch call ends 409 interrupted and its slot stays held, filling the pool"
state: open
kind: bug
area: [provider-golem, tests]
assignee: null
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 294's landing check ran Golem's `pool` part (after `setup`) on
one fresh server. It failed in 1532 s, in checks 294 does not change:

- `inbox-per-call`: "hbnote get ipw-1798730720-62-latch: 409
  {"interrupted":true}", where each of 100 calls on a warm pool must
  answer 200;
- `slot-stale`, `slot-exhausted` and `slot-leak`: "2 slots still held
  60000 ms on: ShemInbox("pool-3-10") slot 0: http-e53f5861-... at
  generation 0; ShemInbox("pool-3-11") slot 0: http-fd81d4d8-...";
- `pool-workers-held`: "every one of its provider's 64 function workers
  is in use", 503, so a triggered latch call was not kept;
- then `timers-pending` (294's) printed nothing for 5 min and was
  stopped as hung, with no worker free.

Alone on a fresh server, `timers-pending` passed (3 ok) and
`http-trigger-at` passed (6 ok): 294's own files are not the cause.

Evidence: `/Users/john/.tmp/agent-a823-logs/t425/l294/golem-parts.log`;
the hang guard's kept folder
`/private/tmp/shem-golem-failed/2026-12-31T15-49-39-506Z-96875`.

The same day ticket 467 found calls ending 409 interrupted in the
`latency` part's shared server, passing alone. This may be one cause
seen twice; this ticket is the pool's side of it: an interrupted call
that leaves its slot, and so a worker, held.

## To find

Why `inbox-per-call`'s latch call is answered interrupted, and why its
slot (and its worker) is not freed after: whether the interrupted end
reaches the slot's holder. Ticket 425's owner wait (an owner keeps an
interrupted call's input slot until its end is in) is not the cause:
the failing run (about 10:50, 2026-12-31) was on 294's tree, which had
neither 392 nor 425; 425 landed later. Once found, check that 425's
wait does not keep such a slot held for good when its end never comes.

## Log

- 2026-12-31: filed from ticket 294's landing (agent a823, the
  coordinator: the pool finding its own ticket, named in 294's commit).
- 2026-12-31: corrected (the coordinator): the run predates ticket 425,
  so its owner wait is not the cause. Ranked high, with ticket 467,
  ahead of 171, 384 and 385: both are hangs or lost calls in the live
  system, likely one cause.
- 2026-12-31: the shared-server ticket is 467, not 453 (453 was taken
  before it was filed).
