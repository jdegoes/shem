---
id: 168
title: "Cluster: a live caller's lease lapses when the file is slow, so its calls are fenced"
state: open
kind: bug
area: [provider-cluster, core, docs]
assignee: unassigned
created: 2026-12-26
updated: 2026-12-26
decisions: []
resolution: null
closed_by: null
---

## Problem

On Effect Cluster, a caller outside the runner's process keeps one
liveness lease per process, `~owner/<o>`, in the shared SQLite file.
It renews the lease every `CALLER_RENEW`. Once the lease has gone
unrenewed for `CALLER_LEASE`, the caller is taken as gone and its
calls are fenced: a running call is interrupted and its record
collected (`code/shem/src/shem/internal/bounds.ts`, about lines 24 to
41).

A renewal is a write, so it waits for the file's one write lock. On a
slow file, a live caller's renewal queues behind other commits, and
the caller is taken as gone, just as ticket 123 finds for shard
leases.

Evidence:

- 118's S3 landing verdict, 2026-12-26 at 02:36 to 02:38 EST, in
  `/Users/john/.shem-test-failures/test-2026-12-26T07-37-16-658Z-l4xZo6`:
  - `audit4-end-kill.log`: "the store's file stayed busy for 15000 ms,
    a lease, before ~owner/o-637689a4-... could be written (the write
    is refused)".
  - `ticket31.log`: the same for `~owner/o-f5b1be24-...`.
- 2026-12-25, in
  `/Users/john/.shem-test-failures/test-2026-12-25T22-50-07-584Z-Sru5Qb`
  and `test-2026-12-25T22-39-53-247Z-RiOJx8`, with "the store's file
  stayed busy for 15000 ms" in the same minutes:
  - audit6-stall: "the control: call a's end never reached its record";
  - audit5-stall: "the control: the caller, stalled past its lease,
    did not hear interruption".

Inference, not traced: the caller's lease, read by time, judges a slow
file the same as a gone caller.

## The question for the semantics

Ticket 123 (provisional, for John) makes a shard's lease on one node
last as long as its runner's process, judged by process identity, with
the time rule as the fallback. The caller's lease could follow the same
rule. But the guide now says that a caller stalled past `CALLER_LEASE`
hears interruption, and audit5-stall checks this with a caller stopped
by SIGSTOP. Judged by its process, a stopped caller is alive and keeps
its calls. So this is a change to the guide's semantics, not only a
fix, and it is John's to decide.

## Expected

A slow file makes a live caller slower; it never makes the caller
gone. Whether a stopped caller keeps its calls is decided and stated.

## Done when

- The caller's lease on Cluster survives a file busy past
  `CALLER_LEASE` while the caller lives. A check holds every renewal
  for longer than the lease, with a mutant that restores the time rule.
- audit5-stall and audit6-stall judge the semantics that is decided,
  and leave the known-fail lists only on a passing full verdict.
- The guide, the Cluster README and the website say what a caller's
  lease means on one node.
