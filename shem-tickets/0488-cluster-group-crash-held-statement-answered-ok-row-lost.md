---
id: 488
title: "Cluster: under a failing disk, a held group answers a statement ok whose row is not in the file"
state: open
kind: bug
area: [provider-cluster]
assignee: agent-ae3e45c1ff0b4a32a
created: 2027-01-01
updated: 2027-01-01
decisions: [1080]
resolution: null
closed_by: null
---

## Problem

In ticket 478's `npm run properties` (Cluster, width 28, under its
lock), group-crash failed its `held` workload with the disk failing at
call 106. This is not ticket 310's control:

- `w3 (statement) answered ok, but its row is not in the file`: a write
  answered as made and lost. That is a durability bug.
- Six transactions (`w0`, `w5`, `w6`, `w8`, `w11`, `w12`) were refused
  with "cannot start a transaction within a transaction": their begin
  ran inside the group already open on the connection.

The output is kept in
`~/.shem-test-failures/properties-2027-01-01T08-10-41-066Z-7I05v1`.

The nested begins point at the connection's transaction state after a
failed call. Tickets 473 (`cache_spill`), 474 (a gone connection) and
478 (`onGone`) all changed this connection path just before the run.
Which build first shows it is not yet known.

## Plan

1. Replay the failing case alone (`held`, a fault at the calls around
   106) on 478's build, on main's, and on main before ticket 473
   (`f07f2d771^`).
2. The build that first shows it owns the fix: a fail-first test, the
   fix and mutants.
3. If it shows only under load, it is still a bug: find the path.

## Done when

A write answered ok is in the file, and no begin runs inside an open
group, in the `held` workload under a failing disk at every call. A
test that fails first checks this, and a mutant is caught.

## Log

- 2027-01-01: filed from ticket 478's properties run; top of the queue.
- 2027-01-01: part one landed. Each of Cluster's rollbacks after a
  failed commit swallowed its own failure (`try { ROLLBACK } catch {}`)
  in the group's commit, the write made alone and the store's batch,
  and went on with the connection: its transaction still open, the
  next statement was answered ok inside it and never committed, and the
  next `BEGIN` was refused as nested, both of this ticket's symptoms.
  A replay with a commit held in the worker showed that path: a group's
  `COMMIT` failed, its `ROLLBACK` met the held commit and failed, and
  every later `BEGIN` nested. Now a `ROLLBACK` that fails discards the
  connection and opens a fresh one (decision 1080), everywhere one is
  made, a transaction's own and a group member's included.
  `test/rollback-failed.ts` (RF-1 to RF-3) fails a `COMMIT` and then its
  `ROLLBACK`. On main's build each case answers a later statement ok
  that is not in the file, refuses a later transaction as a nested
  begin, and never answers a later store write (30 s bound); now each
  answer agrees with the file. Its
  mutants `rollback-swallowed` and `conn-reused-after-failed-rollback`
  are each caught by RF-1 to RF-3. The replay sweep of group-crash on
  478's build, main's and `f07f2d771^` says next whether the ticket has
  another cause; it stays open till then.
  Two batches' anchors moved with the fix and were re-anchored to the
  same edits: commit-off-loop's `ON_LOOP` (the connection is now
  `first`, wrapped to be renewed) and no-spill's `spill-on` (the
  pragmas are now set in `filePragmas`). Run alone, each fails exactly
  its recorded set.
