---
id: 554
title: "Cluster: a write whose COMMIT fails while its caller is interrupted leaves the transaction open, and later writes answered ok are lost"
state: closed
kind: bug
area: [provider-cluster]
assignee: agent-ae3e45c1ff0b4a32a
created: 2027-01-01
updated: 2027-01-01
decisions: [1184]
resolution: "fixed: a failed off-loop commit is rolled back as its failure is answered, on every commit path; the turn let go in the commit's promise"
closed_by: agent-ae3e45c1ff0b4a32a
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
- 2027-01-01: fixed (decision 1184). Two causes, one after the other:
  - The alone path's rollback and turn release ran in the fiber's
    continuation, skipped by an interrupted caller. Moved into the
    commit promise's handlers, the test still failed.
  - Work waiting for the connection is told it is idle in the same
    message handler that hears the commit's answer, before the
    promise's handlers run. It ran inside the transaction the failure
    left open: a statement answered ok and lost, a transaction refused
    as nested (traced: `COMMIT`, then `insert s`, then
    `BEGIN IMMEDIATE`, then `ROLLBACK`). `Conn.later` now takes
    `failed`, called as the failure is answered, before the idle
    waiters. The rollback of every commit path is made there: a write
    made alone, a group's commit, the store's batch and the sweep.
  - A transaction's own `COMMIT` asked through the client (the raw
    path) has no rollback of the provider's. Its group's end and turn
    release moved into the promise's handlers too.
  - The test hook `statement` now fails a call made off the loop in
    flight: the worker answers it in its turn without making it (and
    after a held commit's hold). Before, the hook rejected before the
    call was in flight, and no test could see the order above.
  - `test/interrupted-commit.ts`: IC-1 interrupts a write made alone
    while its failing `COMMIT` is held in flight, then checks that a
    statement, a transaction and a `Store` write are answered ok and in
    the file. IC-2 is its control. Its mutants
    (`test/interrupted-commit-mutants.mjs`) are caught exactly by IC-1:
    `rollback-in-continuation` (main's code) and `rollback-in-promise`
    (the first fix).
  - Rows run alone through the runner: interrupted-commit (2/2),
    rollback-failed (3/3), turn-one-commit, no-spill, lock-ops and
    commit-off-loop, all passing. Cluster's full suite runs once, with
    ticket 310's group-crash on the same branch.
