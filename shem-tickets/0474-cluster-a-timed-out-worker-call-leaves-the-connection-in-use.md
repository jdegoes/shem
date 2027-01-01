---
id: 474
title: "Cluster: a synchronous worker call that times out leaves its connection in use"
state: closed
kind: bug
area: [provider-cluster]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-31
updated: 2026-12-31
decisions: [1054, 1074]
resolution: fixed
closed_by: agent-ae3e45c1ff0b4a32a
---

## Problem

A synchronous call to a SQLite file's writing worker (decision 1054)
waits up to `CONN_WAIT` (60 s) for its answer, then throws "did not
answer". The connection stays in use after that.

- Every later synchronous call waits another 60 s. In ticket 457's
  saturated held-bound-http run, after a 40 MB insert timed out, the
  `rollback` and two pragmas that followed each blocked the loop 60 s,
  240 s in all (`/Users/john/.tmp/t127/rows/hbsat/hb.log`, ticket 473).
- A late answer to the timed-out call can be read as the next call's
  answer. The answer flag is reset before each call, and the worker
  answers in order. So an answer that arrives after its caller gave up
  wakes the next caller, with the wrong result.

## Expected

A timed-out call makes its connection gone, as a worker's exit does:

- that call, and every later one, fails at once, naming the connection;
- pending `later` operations end failed;
- no answer is ever taken for another call's.

Then the store fails, naming the connection. The runner stops, and its
shards move to another runner by the lease. No call hangs, and none is
given a stale answer.

## Plan

1. A test hook that holds the worker on a synchronous op past a short
   `CONN_WAIT`, set only by a test.
2. A fail-first test:
   - the held call fails;
   - the next call fails at once, naming the connection, where on main
     it waits its own `CONN_WAIT` again;
   - a late answer is never taken as another call's;
   - a runner whose store's connection is gone stops, and another takes
     its shards within the lease.
3. The fix: a timeout sets `gone`, closes the port and terminates the
   worker.
4. A mutant that leaves the connection open after the timeout is caught.

## Done when

The test fails on main and passes with the fix, the mutant is caught,
and the guide says what a store whose connection is gone does.

## Log

- 2026-12-31: filed from ticket 457's saturated runs, with ticket 473.
- 2026-12-31: fixed by decision 1074. A timeout ends the connection;
  `test/conn-gone.ts` CG-1 and CG-2 check that later calls fail at
  once, naming it, and are never answered late. Mutant `gone-kept`, the
  behaviour before, is caught by both. The runner clause is split out
  as ticket 478: on one node a runner's life is its process's (ticket
  123), so a runner whose connection is gone keeps its shards while its
  process lives, and moving them needs a choice.
