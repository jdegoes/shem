---
id: 407
title: "Cluster: ticket27's control finds no call ran on a child runner under saturated storage"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [867, 874, 972]
resolution: null
closed_by: null
---

## Problem

In ticket 315's landing run t315-land16 (2026-12-30, under the suite
lock), ticket27's liveness check failed in a way no known-fail entry
names:

```text
AssertionError: the control: no call ran on a child runner (r0:44148d1b:1,
r0:200992b8:1, r0:7f9826ab:1, r0:53bc7f1c:1, r0:660b345e:1,
r0:282d5b88:1, r0:22dbe684:1, r0:18b6c68a:1, , , , , , , , )
```

Every call that ran ran on r0, the runner that does not die, so the test
never reached the crash it tests. The section's storage probe read
"saturated" (median commit 692 ms, worst 3895 ms), Shard lock storage was
"unhealthy" for 1.1 s at the start, and the file's longest silence was
63.8 s. Ticket 315 changes only the mutant batches' tree copy, not Cluster
or this test. The logs are in `/Users/john/.tmp/t126-logs/t315-land16/`
(`cluster-test.log`, `cluster-judge4.log`).

It belongs with tickets 310 (a crash test's control never reaches its kill
point) and 325 (a runner holds none of its assigned shards): runners
starved under saturated storage, so the calls never land on the runner
the test kills.

Unverified: whether the child runners held no shards when the calls were
sent (ticket 325's way, cut short before its own gate), or held them and
the calls still went to r0.

## Expected

The control places calls on a child runner in every run, or fails naming
why it could not (for example, the child holding no shards), so a starved
run is told apart from a routing fault.

## Known failure

Listed under decision 874 while this ticket is open, by its exact words
only: Cluster's known-fail list names ticket27's liveness check with "the
control: no call ran on a child runner". Any other failure of ticket27
holds.

## Done when

- ticket27's control reaches a child runner in full runs, or names its
  cause; the exception and its entry come off Cluster's known-fail list.

## Log

- 2026-12-30: filed from t315-land16 (the coordinator: a new ticket in the
  310 and 325 family, listed by its exact words while open).
