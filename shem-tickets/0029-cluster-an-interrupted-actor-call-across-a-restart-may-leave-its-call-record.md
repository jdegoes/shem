---
id: 29
title: "Cluster: an actor call interrupted by its caller across a restart may leave its call record"
state: closed
kind: bug
area: [provider-cluster]
assignee: unassigned
created: 2026-12-11
updated: 2026-12-11
decisions: [391]
resolution: fixed
closed_by: ae4392e
---

## Problem

Cluster's bookkeeping property (`test/properties-bookkeeping.ts`, the
fast variant in `npm test`) failed once in 19 runs on main at f46e4ea:

```text
Effect Cluster restarted mid-way / call / actor call / the caller interrupts it
  why: the store grew by 1 key(s) in 3 more rounds: ~call/c-fd4d87e1-...
```

A `~call/` record outlived its call: an actor call, interrupted by its
caller on a TestRunner restarted mid-way, left its record in the store.
Each such call leaks one key for good. The other 18 runs passed, so the
leak depends on timing (where the restart falls against the interrupt).

## Expected

Once quiet, the store holds the same keys (but receipts) after 5 rounds
as after 2, on every provider, however a restart and an interrupt fall.

## Plan

Find the window: make the restart land at each point of the interrupt
path (before the interrupt is persisted, between it and the record's
removal, after), deterministically, and see which leaves the record.
Fix it so the record is removed in every order, with a deterministic
test failing before the fix.

## Done when

A deterministic test of each order passes, failing before the fix; the
bookkeeping property passes 30 runs in a row.

## Log

- 2026-12-11: opened from a full verification of main (f46e4ea) after
  the third audit's core and Cloudflare fixes merged.
- 2026-12-11: two windows, both in a provider's stop. (1) The caller
  had the end, or interrupted the call, and its `Done` was on its way
  (`ordered`) when the provider stopped: the stop cut it off, and the
  stop's `left` skipped the call, its handle already out of
  `waitingCalls`. The actor answers no end to a caller that interrupted
  it (ticket 20), so after an interrupt the record never got anything
  more. (2) The end was in the record, not yet polled, when the provider
  stopped: `Done "left"` kept a record whose end had come (decision
  307's guard for an element the end overtook, which ticket 16's
  open-first record made unneeded: an entity with no record drops what
  still comes). `test/ticket29.ts` makes each of five orders happen on
  the TestRunner (a wrapped cluster client holds a chosen `Done`, or a
  caller's polls, unsaved, then the provider is rebuilt over the same
  storage): before the fix, three of them kept the record (the end
  unpolled; the end had, its `Done` cut off; interrupted, its `Done`
  cut off), and the other two (the end after the stop; the `Done` saved
  before it) passed. Now a call stays in `waitingCalls`, with what its
  `Done` says, until that `Done` is handed over, and the stop sends it
  again under the same id; `Done "left"` collects a record whose end has
  come. All five pass, and the full bookkeeping property
  (`test/properties-bookkeeping.ts`) passed 30 runs in a row (seeds
  `bkk-final-1` to `bkk-final-30`), after merging main.
- 2026-12-11: the fourth audit found that "however a restart and an
  interrupt fall" overclaimed this fix: what a record still had to be
  told lived only in the caller's memory, sent by its stop's finalizer
  within 2 s, so a process killed (SIGKILL), or one whose stop took
  longer, left its records for good. Now a call from Effect code opens
  its record with a persisted `Open`, which hands the invocation over
  and watches the caller's lease (`~owner/<process>`): written with the
  process's first call, renewed every second, removed when it has no
  calls waiting or stops. A lease unchanged for 10 s counts its process
  gone, and the record is collected once its end comes. `test/audit4.ts`
  (a caller interrupting its calls and stopping before any `Done` is
  saved) and `test/audit4-killed.ts` (a runner process SIGKILLed with
  six calls waiting) failed before and pass after: no `~call/` or
  `~owner/` key remains.
