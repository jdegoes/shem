---
id: 136
title: "The cost of a pooled worker's snapshot per invocation is unmeasured"
state: open
kind: test
area: [provider-golem]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-24
decisions: [698, 704]
resolution: null
closed_by: null
---

## Problem

Decision 698 (C3) makes a pooled function worker and a timer agent snapshot
at the end of every invocation. Its costs are unproven:

- Golem's admin agent listing was about 13% slower on head than on
  37cc08f1: 3,043 against 3,496 ms per listing, one run each, alone (decision
  704). That may be C3's Snapshot entry per run. It touches only the
  harness's admin listing.
- A Snapshot entry per run grows each worker's oplog and storage, and
  nothing measures that.
- Small-throughput runs look bimodal, which may be noise (unproven).

C4, a host call by which an agent snapshots itself when it chooses, would
let the policy be by entries written. It is filed as G71 (unsent).

Evidence: decision 704's table; /Users/john/.tmp/t32-env/landing/full-main-1.log
(the pool, throughput and latency parts).

## Expected

C3's costs are measured, and a decision keeps C3 or changes the policy.

## Plan

Measure, alone and repeated, against 37cc08f1: the listing per pair, a
worker's oplog length and storage after N runs at everyN(1) and everyN(50),
and the small-throughput distribution.

## Done when

- At least three runs each, the table recorded in a decision with C3 kept
  or changed.
- If changed, the restore check (decision 699) still passes.
