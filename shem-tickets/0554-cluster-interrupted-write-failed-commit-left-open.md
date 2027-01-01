---
id: 554
title: "Cluster: a write whose COMMIT fails while its caller is interrupted leaves the transaction open, and later writes answered ok are lost"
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

Found by ticket 310's group-crash (`interrupt1, fault at 18`, 3 of 3
alone). A write made outside a transaction is made in one of its own
(`BEGIN IMMEDIATE`, it, `COMMIT`, in `src/shem-cluster.ts`, the client's
`alone` path). Its `COMMIT` is asked of the worker, and the rollback of a
failed one (`rollbackOrDiscard`) and the release of its turn run in the
fiber's continuation after it. A caller interrupted while the `COMMIT` is
made never runs that continuation. If the `COMMIT` then fails, no
`ROLLBACK` is made: the connection stays inside the transaction, and
every later write runs inside it, is answered ok, and is never
committed. In group-crash's run, w10 (a statement) was answered ok and
its row was not in the file, the last transaction did not land, and w4,
w5 and w11 were refused ("cannot start a transaction within a
transaction").

A write answered ok and then lost is never listed as known.

## To do

- Roll back a failed `COMMIT`, and let its turn go, in the commit
  promise's own handlers, not the fiber's continuation.
- Check every other commit path (the store's batch, a group's commit,
  the sweep's) for the same shape.
- A deterministic check: an interrupted write whose `COMMIT` fails, the
  failure answered in flight from the worker, as a real one is; every
  later write answered ok is in the file. A mutant that puts the
  rollback back in the continuation is caught.

## Log

- 2027-01-01: filed by agent ae3e45c1ff0b4a32a from ticket 310's
  group-crash.
