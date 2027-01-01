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
