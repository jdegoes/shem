---
id: 526
title: "Cluster: statements inside a transaction still block the main thread, against decision 775"
state: open
kind: bug
area: [cluster]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: [775, 779, 1180]
resolution: null
closed_by: null
---

Parked: this is the work decision 779 (John's) parked with ticket 113's
worker-thread store, on branch `t113-B2` (ece76ec4), until John decides it
is worth several days. Not taken until he does.

## Problem

Found in ticket 113's close (decision 1180). Decision 775 ruled that no
store statement blocks the main thread, transactions and savepoints
included. Since ticket 443 every commit runs in the file's worker, off
the event loop. But the statements inside a transaction are still
asked synchronously of the worker (`Atomics.wait` in `workerConn`,
`code/shem-cluster/src/shem-cluster.ts`), so the loop waits for each.

Measured on main (94411ca1e) by ticket 113's script
(`/Users/john/.tmp/t127/m113/measure113.mjs`), 50 calls that each change
an actor's state, beside 0, 4 and 8 processes making synced commits:
the statements left on the loop were at most 0.6 to 21.1 ms each (the
longest a `begin immediate`, 8 loaders), 187 to 1977 ms in all per
phase. The table is in ticket 113's log.

## Plan

1. Make each statement inside a transaction async on the worker, as
   commits are, with the transaction's statements still in its order.
2. The no-blocking-wait check decision 775 names: every statement slow
   on the worker, the event loop required to keep ticking, and a
   mutant that puts one synchronous ask back, caught.

## Done when

No statement of a Cluster file's writing connection waits on the main
thread, checked as above, with Cluster's npm test and properties
passing.

## Log

- 2027-01-01: takes over from ticket 113 (closed) the known-fail
  entries "Error: database is locked" of ticket27, ticket27-end,
  ticket28 and ticket31 (`/Users/john/.tmp/t141-tools/cluster-known-fail.txt`,
  decision 867), by their words only. A statement asked synchronously of
  the worker while a commit of this process is in flight is refused at
  once with those words (`inFlight` in `src/shem-cluster.ts`), which
  statements made async would not be: inference, not traced for these
  files.
- 2027-01-01: the entry above is wrong, traced since, and these four
  known-fail entries do not belong here.
  - On main, a statement of this process is not refused while its own
    commit is in flight. It waits behind the connection's lock, ordered
    after the commit. Shown by order, not timing
    (`/Users/john/.tmp/t127/m527/own-commit.mjs`): the writing
    connection's next COMMIT held in the worker 1500 ms and 7000 ms (past
    the 5 s busy timeout), a second call to another actor asked once the
    held COMMIT was asked. No statement was asked while it was held, none
    failed, and both calls answered, the second once the commit ended
    (1727 ms, 7217 ms).
  - Of the kept failures of ticket27, ticket27-end, ticket28 and
    ticket31 with "database is locked" (`~/.shem-test-failures`, from
    2026-12-31 17:00Z on), only one run's were `inFlight`'s ("this
    process's commit is being made"): ticket 443's branch, 17:38Z, before
    its last commits landed. None since.
  - Every other one is SQLite's own busy, another process's lock, in a
    runner's storage read loop ("Could not read messages from storage",
    a WARN, read again at its next loop), in the runners' logs the test
    prints after its failure. The failures themselves were other ways:
    ticket31's of 2027-01-01 03:16Z was "liveness (storage saturated: ρ
    0.99 ...)", ticket27-end's of 2026-12-31 18:57Z "the control: r1 did
    not die at a run's end".
- 2027-01-01: the runs where "Error: database is locked" is a test's
  own thrown error, under its not-ok line, all predate ticket 443's
  commits off the loop (its last landed 2026-12-31 15:42 EST):
  `/Users/john/.tmp/t127/f186b/cluster-test.log` (ticket31 and
  ticket27-end, tree `t186`, 2026-12-27 19:43 to 19:49), and
  `/Users/john/.tmp/t126-logs/f2-dry1` and `f2-dry2` (ticket28, tree
  `t123`, 2026-12-27 13:30). Then commits were made on the main thread,
  so the error was SQLite's busy wait ending, as ticket 113 named. None
  is on main since 443, so the reading above stands, and no ticket is
  filed for it.
