---
id: 465
title: "Cluster: deploys-rolling's control finds every actor on the runner in this process under load"
state: open
kind: test
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

Split from ticket 454, which fixed deploys' C5. In full443-f1 (ticket
443's run of Cluster's `npm test` at width 28, 2026-12-31, load 16 to
18, the store saturated), `test/deploys-rolling.ts`'s control, "both
codes answered while both ran", read twelve answers of `compatible`
and none of `v1`: every actor was placed on the runner in this
process, the v1 child runner holding none of their shards.

The check already waits on `shardsShared` (`test/shards.ts`) for both
runners before it places any actor, so the cause is not the wait
ticket 454 named: either the file's locks lead the runner's own view
of the assignment, or the keys `k0` to `k11` went where the locks do
not say. Unverified: neither has been reproduced. The log is
`/Users/john/.tmp/t127/rows/full443-f1-test.log`, and the kept
failures are in
`~/.shem-test-failures/test-2026-12-31T18-57-12-176Z-e4m28x`.

## Expected

The control places its actors only once the runner in this process
routes to both runners as the file's locks say, or it picks keys by
the assignment and checks where each one ran.

## Plan

- Reproduce under load and see which of the two causes it is.
- Wait on that state (the runner's own routing, or the keys by the
  assignment), with a named bound and no sleep, and a mutant that
  removes the wait.

## Done when

- The control waits on state, is kept, and passes at width 28 under
  load with no bound raised.

## Log

- 2026-12-31: split from ticket 454 (agent-459). The wait 454 asked
  for, `shardsShared`, was already there, so this half needs its cause
  found first.
- 2026-12-31: cause looked for (agent-459), not settled.
  - **The kept logs:** the file ran 102 s, with a 96.7 s silence after
    the runner in this process listened. Neither runner logged
    Effect Cluster's "Shard lock storage is unhealthy", so neither
    runner's own refreshes failed past their bound. Nothing in them
    says where the shards were when the actors were placed.
  - **The code (inference, unverified):** the twelve answers need the
    runner in this process to host the v1 runner's shards, so the v1
    runner left that runner's ring after `shardsShared` held. Effect
    Cluster's Sharding drops a runner from every ring, its own too,
    when its row is marked unhealthy (`setRunnerHealth`, by the health
    check's `isAlive`) or when `getRunners` stops returning it. In
    Shem's `leased` storage, `getRunners` keeps a live runner judged by
    its process (ticket 123). Two paths could still drop one on a
    saturated file. First, a runner judges by time until its identity
    row is written (`shem_runner`, retried in the background), so a
    late heartbeat drops it. Second, `lifeHealth` falls back to a ping
    whenever its read of the file fails.
  - **A repro:** 24 runs (8 copies at once, 3 rounds, under Cluster's
    lock, at a machine load near 15) all passed.
  - **Landed:** `placementTimeline` (`test/shards.ts`), which the
    check prints when it fails: each runner's `healthy` flag, the
    shards it holds and the heartbeats' ages, from the file's start,
    at each change. The next failure names which path it was. This
    ticket stays open for that failure, then the fix and its mutant.
