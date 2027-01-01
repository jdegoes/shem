---
id: 452
title: "Golem: in the pool part, a latch call ends 409 interrupted and its slot stays held, filling the pool"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent-a823b6689371f217e
created: 2026-12-31
updated: 2027-01-01
decisions: [1087]
resolution: fixed
closed_by: decision 1087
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
- 2027-01-01: read from the kept server log (agent a823). The coordinator
  ruled that an interrupted answer at the router's budget is the
  designed end for a call that ran out of budget. The questions left
  were why host calls came seconds apart and why slots stayed held.
- 2027-01-01: closed by agent a823, decision 1087 (results below).

## Found: the router's budget, and the check's own latches

### The 409

Note 62's read began at 15:27:45.530 and was answered at 15:28:30.537
(45,006 ms). The router was created in 484 ms and invoked at
15:27:46.993. It called the note actor through `ShemInbox("pool-3-4")`
and `ShemSender("pool-2-10")`. Its request's deadline, `REQUEST_BUDGET`
(40 s from the route's start), ran out mid-call. The call ended
interrupted, as designed, and `Http` answers an interrupted end 409
`{"interrupted":true}`. The same read elsewhere in the run took 581 ms.

### Why every step was slow: unexplained, Golem's (G78)

Nothing marked the server out:

- Its RSS was 43 GB of 128 GiB usable.
- There was no `MemoryPressure` or `OutOfMemory` record.
- It logged 14,112 records in the 55 s window, about 260 a second.

Yet 112 of the router's gaps between records were over 100 ms, and they
make up 44 of its 47 s. For example, the router took 351 ms from
`wasm-rpc::activate` to "Ensuring local target worker exists", and the
note actor 2.1 s for the same pair of records.

This is G78's third observation seen again: everything inside an
invocation is slow. We have not told guest time from Golem's time
apart, and we took no CPU samples. The machine's load average was 26
to 39 on 32 cores, with other suites running, so load is not ruled out.
The record is in G78, with
`evidence/G78/slow-host-calls-pool-2026-12-31.txt`. It is Golem's to
diagnose, and there is no workaround.

### The held slots and workers: the check's own latches

`inbox-per-call` warms the pool with 64 `fnlatch` calls. Each holds a
pooled worker, and a call slot, until its latch is released. The check
polls each note, then releases every latch.

Note 62's poll threw on the 409, so none of the 64 latches was
released. They are durable: they stayed held through the part's
restart. Every check after that met a pool its predecessor had filled:

- `slot-stale`, `slot-exhausted` and `slot-leak` failed on "2 slots
  still held".
- `pool-workers-held` failed on "every one of its provider's 64
  function workers is in use".
- `timers-pending` found no worker free and hung.

None of these is a Shem leak. Each slot and worker was held by a call
still running, as the slot rules say it must be.

## Fix (decision 1087)

- **The poll asks again.** `inbox-pool.mjs`'s note poll treats a 409
  `{"interrupted":true}`, the router's budget end, as no answer yet,
  as it does a 503. It says so and asks again within its own bound
  (`LATCHED_BOUND`), because a read that ran out of budget did not
  read the note.
- **Latches are released on failure.** `inbox-per-call` releases every
  latch it made in a `finally`, when it fails too, and says how many it
  released. A failure there no longer fills the pool for the checks
  after it.
- **Live rows, under the suite lock.** Three runs of `inbox-pool.mjs`:
  - control: main's file, with a throw planted where the latches are
    released;
  - the fixed file, with the same throw;
  - the fixed file as it is.

### Results (2027-01-01, one server each, under the suite lock)

- **Control** (main's file, the throw planted): exit 1. `inbox-per-call`
  failed on the plant, and `slot-stale`, `slot-exhausted` and
  `slot-leak` failed on "64 slots still held 60000 ms on", as in
  ticket 294's run. 2 ok.
- **Fix** (the fixed file, the same throw): exit 1, on the plant alone.
  It said "64 released after it", and every check after it passed.
  5 ok.
- **Run** (the fixed file as it is): exit 0, 6 ok.
- Server logs: `ctl-server.log.gz` and `fix-server.log.gz` in the
  agent's log folder (`t452/live`).
