---
id: 577
title: "Cluster: its background reads (protocol renewal, lease watch, a call's record) are made off the loop, from a read connection in a worker"
state: open
kind: bug
area: [provider-cluster]
assignee: agent-ae3e45c1ff0b4a32a
created: 2027-01-01
updated: 2027-01-01
decisions: [1189]
resolution: null
closed_by: null
---

## Problem

Ticket 527's profile, taken under disk load, found 9 event-loop stalls
over 50 ms, up to 463.5 ms. Each was the store's point read, `select
snapshot from shem_actors where id = ?`, made synchronously on the main
thread's read-only connection. By caller:

- 5 were `protocolGuard`'s renewal of `~protocol`;
- 2 were `watchLease` on another process's lease (`~owner/<o>`);
- 2 were the `ShemCall` entity reading a call's record.

A copy of committed snapshots cannot serve these reads (527's log):
they exist to see other processes' writes.

## Plan (decision 1189, provisional)

- Give Cluster's own background reads an asynchronous read of committed
  state, made by a read-only connection in a worker thread. The loop
  runs while the read waits on the disk. The `Store` contract is
  unchanged: core's `load` stays synchronous.
- Move the three callers onto it: the protocol renewal, the lease
  watch, and the `ShemCall` entity's record read. The last goes through
  the entity's gated store (`readingThrough`), so it must keep its
  overlay and gate: a write not yet committed is still read from the
  overlay.
- Same snapshot semantics as today's main-thread reads, argued for WAL.
  Each read is one statement outside a transaction, so it sees the last
  commit made before it began, on either connection. The overlay gives
  the writes this process has not yet committed, as it does now.
- Fail-first: hold one of those reads in the worker (a test hook, as
  `holdCommit` does for a commit) and show the loop ticks and a timer
  fires on time meanwhile. On main it does not.
- A mutant that puts the read back on the loop must be caught.
- Rerun ticket 527's setup (`/Users/john/.tmp/t127/m527/`) and show the
  7 stalls of the protocol renewal and the lease watch gone, and the
  call record's 2.
- Document it in Cluster's README and the providers page.

## Done when

The three reads are made off the loop, checked as above, and ticket 527
closes on this ticket's landing.

## Log

- 2027-01-01: filed by agent ae3e45c1ff0b4a32a at the coordinator's
  ruling on ticket 527. Taken after tickets 478, 554 and 310 land.
