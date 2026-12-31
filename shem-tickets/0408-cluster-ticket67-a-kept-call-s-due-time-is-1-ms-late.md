---
id: 408
title: "Cluster: an actor's call at a time is listed 1 ms after the time it was given"
state: open
kind: bug
area: [provider-cluster, inspection]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [391, 874, 972, 973]
resolution: null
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
