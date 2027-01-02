---
id: 156
title: "Core: the store contract's sync reads become Effects, on every provider"
state: open
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: agent
created: 2026-12-25
updated: 2026-12-25
decisions: [391, 775, 779]
resolution: null
closed_by: null
---

Parked: on branch `t113-B2` (ece76ec4), by decision 779, until John
decides it is worth several days.

## Problem

The coordinator's invariant for ticket 113 is that no store statement
blocks the main thread. Core's store contract
(`code/shem/src/shem/internal/local.ts`) reads synchronously:

- `SystemStore`: `load`, `ids`, `loadClients`, `stamps`, and the
  lookup `waiting` makes;
- `ReceiptStore`: `load`, `running`, `removeDue` (a delete), `next`
  and `ended`.

On Cluster each of these is a SQLite statement. Ticket 113 moves every
other statement onto the connection's thread. These reads stay on the
main thread, on a read-only WAL connection, where a slow page read
still blocks the event loop. They are 113's one named exception.

## Expected

Each read above returns an Effect, on every provider, with one law on
all of them (decision 391). The memory store answers synchronously, as
its writes do now (decision 434).

## Plan

1. Restate the turn-ordering laws that the sync reads give for free
   today, and check each on the memory provider and on Cluster before
   anything changes. A turn reads its state and applies it with no
   yield between, so no other turn of the same entity interleaves.
   Ticket 27's and 31's run marks and ticket 32's sweep each read and
   act in one step.
2. Change the contract, and then its callers:
   - the in-process system's recovery, turns, attach and receipt
     sweep (`local.ts`);
   - `inspection.ts`;
   - `launch.ts`'s memory and SQLite stores;
   - Cluster's `sqliteStore` and its callers;
   - Cloudflare's store;
   - any store of Golem's provider.
3. Remove 113's read-only connection and its exception, so that 113's
   no-blocking-wait check covers every statement with none named.

## Done when

- No store read is synchronous on any provider.
- Each turn-ordering law has a check that passes on every provider,
  with a mutant that yields between a read and its use.
- 113's no-blocking-wait check names no exception.

## Log

- 2026-12-25: split from ticket 113 by the coordinator. It comes next
  after 113.
- 2027-01-01: ticket 527 measured this ticket's named exception on
  Cluster under disk load. Outside startup, 9 of 11 event-loop stalls
  over 50 ms, up to 463.5 ms, were the store's point read, `select
  snapshot from shem_actors where id = ?`, on the main thread's read
  connection, reached from `load`. The numbers, and a one-read
  alternative to this ticket that leaves the contract as it is, are in
  ticket 527.
