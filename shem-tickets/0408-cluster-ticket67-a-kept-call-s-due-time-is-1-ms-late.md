---
id: 408
title: "Cluster: an actor's call at a time is listed 1 ms after the time it was given"
state: closed
kind: bug
area: [provider-cluster, inspection]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-30
updated: 2026-12-31
decisions: [391, 874, 972, 973]
resolution: fixed
closed_by: null
---

## Problem

In ticket 315's landing run t315-land16 (2026-12-30, under the suite
lock), ticket67's T67-CL1 failed its check "pending, one actor: its call
an hour ahead". The actor's call, sent with `trigger-at` set to
`2026-12-31T05:16:32.439Z`, was listed with the due time
`2026-12-31T05:16:32.440Z`:

```text
        'pending',
  +     '2026-12-31T05:16:32.440Z',
  -     '2026-12-31T05:16:32.439Z',
        't67-later'
```

The function's call, sent the same way with a time 100 s later, was
listed at its own time. ticket67 passed in a823's s392b on main. The
file's longest silence was 45.7 s. Ticket 315 changes only the mutant
batches' tree copy. The logs are in
`/Users/john/.tmp/t126-logs/t315-land16/`.

A stored due time 1 ms off the one given is a correctness question until
proven otherwise (decision 391), not a load failure: the listing shows a
time the caller never asked for.

## Leads

All unverified:

- The expected time computed at a different instant from the one sent.
  In `test/ticket67.ts` both come from one `at = new Date(t0 + 3_600_000)`,
  so this would have to be on the server's side.
- Millisecond rounding or truncation in the round trip through SQLite or
  `Date` (Cluster's `cluster_messages` row, or Shem's reading of it).
- The due time derived from the clock twice: for example, the time turned
  into a delay against one reading of the clock, and back into a time
  against a later one, so a clock tick between them moves it.

## Rank

Ahead of ticket 300, so it is not left lying around as an exception.

## Expected

A call given a time is kept and listed at exactly that time.

## Known failure

Listed under decision 874 while this ticket is open, by its exact words
only: Cluster's known-fail list names T67-CL1 failing "pending, one actor:
its call an hour ahead" with key `t67-later` and the due time listed
exactly 1 ms from the due time given, either way (decision 973). Any
other failure of ticket67, a 2 ms or a 1 s difference included, holds.

## Done when

- The cause is found and fixed, with a check that fails without the fix;
  the exception and its entry come off Cluster's known-fail list.

## Log

- 2026-12-30: filed from t315-land16 (the coordinator: a fault ticket, not
  a load ticket, ranked ahead of 300).
- 2026-12-30: the exception narrowed from one second to exactly 1 ms (the
  coordinator; decision 973).
- 2026-12-31: cause found and fixed on branch t408 (agent ae3e45). The
  path of the time: `triggerAt(at, ...)` gives the provider a `Date`
  (whole milliseconds). Cluster's `trigger` computed
  `delay = at.getTime() - Date.now()`, then `due = Date.now() + delay`
  for Shem's timer record (`~timer/<id>`, its `at`, which the listing
  reads) and the persisted `DeliverLater`. Two reads of the clock: a
  millisecond's tick between them keeps the call 1 ms late. The record
  is JSON in Shem's store, and the message's time is rounded up to a
  whole millisecond only when fractional (`Math.ceil` in `dispatch`),
  so no rounding or column type is involved. The function's call
  (`triggerFunction`) passes its time through unchanged, which is why
  it was listed right. The fix reads the clock once (`now`), so
  `due = at.getTime()` exactly.

  The check: `test/ticket408.ts`, T408-1, with `Date.now` stepping one
  millisecond on every read, triggers calls at a second's carry (…06.999
  and …07.000), a minute's, an hour's and a day's, at `…438.5` and
  `…439.5` given to `new Date`, and at T67-CL1's `.439`, and reads each
  timer record. Before the fix every one was kept exactly 1 ms late
  (for example "given 2027-03-03T05:16:32.439Z, kept
  2027-03-03T05:16:32.440Z (1 ms off)"); after it, each is kept at its
  given time. Its mutant `clock-read-twice` (`test/ticket408-mutants.mjs`,
  in the npm test chain) puts the second read back and is caught in its
  words. ticket67 passes through the runner. The known-fail entry comes
  off at the landing (kf-update4), and with the close the exception
  ends.
- 2026-12-31: the same fault searched for in every provider (the
  coordinator; decision 391), before the landing: none has it.
  Searched in `code/shem/src/shem/internal`, `code/shem-golem/src`,
  `code/shem-cloudflare/src` and `code/shem-cluster/src` for
  `Date.now() + delay`, `getTime() - Date.now()`, `- Date.now()`,
  `Date.now() +` and every `at.getTime()`, then read each path that
  takes a given time:
  - core (memory, SQLite): `invokeAt` and `callAt` get `at.getTime()`;
    `schedule` stores `{ at }` as given; the clock is read only to wait
    (`left = t.at - Date.now()`, never stored).
  - Golem: actors' `sendWire(..., at)` stores `later(at, ...)` and
    functions' `keepTimed` stores `Math.ceil(at)`, a whole millisecond
    already; the waker sleeps `at - Date.now()` in a loop, storing
    nothing.
  - Cloudflare: `/triggerAt` passes `at.getTime()`; `schedule` stores
    `{ at }` as given; only the alarm is `max(ceil(at), Date.now() + 1)`,
    which is when to wake, not the listed time.
  - Cluster's `triggerFunction` keeps `min(at.getTime(), MAX_DATE)`.
  Only Cluster's actor `trigger` turned the delay back into a time
  against the clock, so only Cluster changes, and f408a stays as
  queued.
