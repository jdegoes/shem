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
