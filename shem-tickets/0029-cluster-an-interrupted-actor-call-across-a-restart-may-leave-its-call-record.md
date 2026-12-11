---
id: 29
title: "Cluster: an actor call interrupted by its caller across a restart may leave its call record"
state: open
kind: bug
area: [provider-cluster]
assignee: unassigned
created: 2026-12-11
updated: 2026-12-11
decisions: [391]
resolution: null
closed_by: null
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
