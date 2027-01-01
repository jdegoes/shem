---
id: 473
title: "Cluster: a statement larger than the page cache writes the WAL while the event loop waits"
state: open
kind: bug
area: [provider-cluster]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-31
updated: 2026-12-31
decisions: [1054]
resolution: null
closed_by: null
---

## Problem

Ticket 443 (decision 1054) moved each SQLite file's writing connection
into a worker. A `COMMIT` is made off the loop, and a statement is a
synchronous call: the loop waits (`Atomics.wait`) for the worker's
answer. Decision 1054 rests on a statement in WAL mode making no IO to
speak of. That fails for a statement larger than SQLite's page cache
(2 MB by default). Inside an open transaction, SQLite spills the
transaction's dirty pages to the WAL during the statement, and the loop
waits for those writes.

Measured on plain `node:sqlite` (WAL, `synchronous = full`, `fullfsync`,
`cache_size -2000`), a 40 MB insert inside `BEGIN IMMEDIATE` grew the WAL
from 12 KB to 38.5 MB during the statement, before `COMMIT`. With
`pragma cache_spill = off` it stayed at 12 KB until `COMMIT`
(`/Users/john/.tmp/t127/wk/spill.mjs`).

In ticket 457's saturated runs, `held-bound-http.ts` saved an actor
holding about 40 MB of state. That insert, a synchronous `run` with
40,011,303 characters of arguments, went unanswered for the full 60 s of
`CONN_WAIT` beside 16 processes committing with `F_FULLFSYNC`. The event
loop was blocked throughout, and the runner's HTTP port answered nothing.
Evidence: `/Users/john/.tmp/t127/rows/hbsat/hb.log`, from a dist with
every synchronous worker call, main-thread read and loop drift timed.
Idle, the same run had no synchronous call over 100 ms.

## Expected

A synchronous statement on the writing connection makes no write IO:
the transaction's pages are written when its `COMMIT` is made, off the
loop. A second path is to be measured as well. A statement asked while
the same worker makes another transaction's `COMMIT` must not wait on
that flush. By decision 1054 it fails at once as a busy file; this is
checked, not assumed.

## Plan

1. A fail-first test on main's code: a write larger than the cache,
   inside a transaction of the store's connection, leaves the WAL's size
   unchanged until `COMMIT`. On main the WAL grows during the statement.
2. Measure the second path: a synchronous call asked while a `later`
   `COMMIT` is being flushed is answered at once, not after the flush.
3. Fix what the measurements show: `pragma cache_spill = off` on the
   writing connection.
   - Its cost: a transaction's dirty pages stay in memory until
     `COMMIT`, so a transaction's memory grows with its write. The bound
     is about the size of the state being saved, which the process
     already holds in memory.
   - Check that no Cluster transaction writes far more than it holds:
     migrations, the collector's deletes, a shard's bulk updates.
   - Record the bound in a decision.
4. Remove `held-bound-http` from ticket 457's list; this ticket covers
   its blocked loop.

## Done when

- The fail-first test fails on main and passes with the fix, with a
  mutant that turns the spill back on caught.
- The second path is measured and recorded.
- The decision states the memory bound, and the audit of Cluster's
  transactions is in this log.

## Log

- 2026-12-31: filed from ticket 457's saturated runs (the coordinator
  asked that the blocked loop be found before held-bound-http gets a
  gate). Ranked high.
