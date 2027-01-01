---
id: 488
title: "Cluster: under a failing disk, a held group answers a statement ok whose row is not in the file"
state: open
kind: bug
area: [provider-cluster]
assignee: agent-ae3e45c1ff0b4a32a
created: 2027-01-01
updated: 2027-01-01
decisions: []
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
