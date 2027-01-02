---
id: 527
title: "Cluster: the event loop stalls for up to half a second under disk load, in the store's main-thread read"
state: open
kind: bug
area: [cluster]
assignee: agent-ae3e45c1ff0b4a32a
created: 2027-01-01
updated: 2027-01-01
decisions: [1180]
resolution: null
closed_by: null
---

## Problem

Found in ticket 113's close (decision 1180). In ticket 113's measurement
(`/Users/john/.tmp/t127/m113/measure113.mjs`) on main (94411ca1e), a
Cluster host making 50 sequential calls beside 4 processes making synced
commits had one event-loop delay of 525.3 ms (p99 12.1 ms), and beside 8
one of 243.4 ms (p99 19.7 ms). The statements of the writing connection
that wait on the loop were at most 6.5 and 21.1 ms in those runs, and
every commit ran off it. So something else holds the loop for up to
half a second. Candidates, none checked: the main thread's read
connection, a synchronous file call, a garbage collection.

A stall that long on the loop would starve the suite's liveness checks
(heartbeats, lease renewals, silence deadlines), so it may be a common
cause of failures seen only under the suite's load.

## Plan

1. In the same loaded setup, take a sampling profile (`node
   --cpu-prof`, with the event-loop delay recorded by time) and find
   the samples at the longest delay; name the call.
2. Fix it by the cause, with a check that fails on main.

## Done when

The call is named with its profile, and fixed or filed with its owner.

## Log

- 2027-01-01: takes over from ticket 113 (closed) the known-fail
  entries for the event loop's stalls
  (`/Users/john/.tmp/t141-tools/cluster-known-fail.txt`, decision 867),
  by their words only: lock-ops's LO7 ("shard N answered gone N ms into
  the queued work"), sqlite-one-writer's SQ1, SQ2 and SQ4, and
  store-busy's SB-3 and SB-4. That their cause is this ticket's stall is
  inference, not measured: ticket 310's Cluster npm test had SB-4's
  "the write of no shard was refused 6166 ms after the lock was taken,
  not at the lease (6000 ms)", 166 ms late, as a stalled loop makes a
  timer late. This ticket's profile is to say.
- 2027-01-01: measured, under Cluster's lock, in ticket 113's loaded
  setup: 50 calls made one after another, then 50 at once, beside 4
  and 8 processes making synced commits. Each run had a CPU profile
  (1 ms samples) with every loop stall over 50 ms marked by time
  (`/Users/john/.tmp/t127/m527/`: `m527b.mjs`, `prof527.mjs`,
  `stalls-*.txt`). The second set of runs (4c, 8c, 8d) also timed each
  statement on the store's read connection (`reads`) over 5 ms.
  - Outside startup, where module loading took 352 to 622 ms, the runs
    had 11 stalls over 50 ms. In 9 of them the stall is one statement:
    the store's point read, `select snapshot from shem_actors where id
    = ?`, on `reads`, on the main thread. Its time covers the stall
    within 1.4 to 4.2 ms: 461.4 ms of a 463.5 ms stall, 210.9 of 212.8,
    143.7, 133.1, 113.3, 58.5, 56.6, 55.5 and 54.3.
  - It is reached through `load` and `overlaid` from the runtime's
    reads: lease renewals and watches (dist lines 610 and 677), call
    records (1356 and 1359), and a load at 1406.
  - Two more stalls are the writing connection's own synchronous
    statements, inside a transaction (ticket 526's domain). One was an
    `UPDATE "cluster_messages"` in a grouped transaction, 165.5 ms of
    a 181.7 ms stall (4 loaders, calls at once). The other was a
    `prepare` and a file read, 140.5 ms in all (8 loaders, calls one
    after another).
  - Largest loop delays, calls one after another: 44, 465.8 and 118
    ms (4c, 8c, 8d). Calls at once: 183.8, 67.1 and 20.8 ms. p99 was
    7.1 to 10.1 ms. The first four runs (4a, 4b, 8a, 8b, before
    reads were timed) had maximums of 50.2 to 211.3 ms; their
    profiles showed the same `load`, `overlaid`, `get` stacks.
  - Inference, not measured: the read waits on the disk, not on a
    lock. It is a read-only WAL connection. Its stalls hold 1 to 5
    samples for up to 463 ms, so the main thread was blocked in a
    system call, not running. Under the loaders' fsyncs, a page not in
    the cache takes that long to read.
- 2027-01-01: written up under ticket 156 (core's synchronous store
  reads on the main thread), by the coordinator's direction. This
  ticket measures 156's named exception: the read 156 says "still
  blocks the event loop" on a slow page read is the one read here.
  Ticket 156 is parked by decision 779.
  - 779's parked work changes every store read, on every provider, to
    an Effect (156). Ticket 526 is "every statement async" on Cluster's
    writing connection. Both change a contract or every call.
  - Moving this one read off the loop touches one provider and one
    statement, and no contract. `SystemStore.load` stays synchronous,
    so the read must be answered without the disk. One shape (a
    proposal, not built) is a copy of the committed snapshots of the
    actors this process hosts. It would be filled as each write
    commits, beside the overlay of the writes not yet committed, and
    dropped when the shard is lost. A load then reads the disk only
    for an actor the process has not yet loaded.
  - That shape leaves the writing connection's on-loop statements (2
    of the 11 stalls) to 526, and the reads 156 lists other than
    `load` as they are.
  - Not built: the measurement was the task. Whether to build it is
    the coordinator's or John's call.
- 2027-01-01: the copy of committed snapshots is not built. The
  coordinator ruled to build it only if it is exact by argument, and it
  is not exact for the reads that stall. Each of the 9 stalls was
  matched to its caller in the profile (dist lines of the measured
  build):
  - 5 (463.5, 145.1, 115.1, 58.4 and 55.9 ms) are `protocolGuard`'s
    renewal reading `~protocol`. Every runner on the file writes that
    record by swap, so a copy in one process misses the others'
    writes.
  - 2 (212.8 and 59.4 ms) are `watchLease` reading another process's
    lease (`~owner/<o>`). Only that other process writes it, so this
    process never has it in a copy.
  - 2 (136.2 and 62.7 ms) are the `ShemCall` entity's gated store
    reading a call's record. The entity writes it under its fence, but
    a submitted call's record is saved first by its caller, in another
    process. Its exactness would need an argument for each key, and it
    would remove at most these 2 stalls.
  - So a copy of this process's own writes cannot serve 7 of the 9,
    because those reads exist to see other processes' writes.
  - An alternative for the coordinator (not built): the 7 are Cluster's
    own runtime reads, in its own fibers (the protocol renewal, the
    lease watch), not `Store.load` calls from core. They could read
    committed state off the loop, asynchronously, from a read
    connection in a worker. They would be exact as now, with one
    provider and no contract change. The core reads 156 lists would
    stay as they are.
