---
id: 600
title: "Cluster: RAE2's call e21 heard its run's six elements but never its end, under load, with the storage not saturated"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

In ticket 509's Cluster `npm test` (agent-459, tree c5506bb3a, the
Cluster lock taken 22:20 on 2027-01-01, a load average of about 30 to
50), `test/run-after-end-keyed.ts` failed RAE2's liveness half. Its
safety half passed. No ticket held it. 509 changes only the HTTP
port's headers (`listen`), which RAE2 does not use.

- Call e21 (`Fn.client(Stream)`) heard all six elements of run
  `r2:657a327e`, then nothing. It ended gated, "not done within its
  gate, 129510 ms", past its 65 s deadline.
- The DEADLINE report shows the call's `Open` message unprocessed on
  shard `default:288`, held by `localhost:30500`, and the function's
  `Run` unprocessed on shard `default:103`, held by `localhost:30502`
  (r2). The call record `~call/...` has `count` 6, and `~fnrun/` is 2.
  r1 (`localhost:30501`) was unhealthy, killed after saving another
  call's end, as the check means it to be.
- The storage probe: ρ 0.30, E 231 ms a commit, Q 198 ms. The file was
  not saturated, so this is a liveness miss, not a slow disk.

The file passed alone on the same tree afterwards
(`/Users/john/.tmp/agent-459/t509/alone/run-after-end-keyed.log`).

Kept in `code/shem-cluster/evidence/ticket-600/`:
`run-after-end-keyed.log.gz` (the failure's output, with the DEADLINE
report) and `suite-cluster-test.log.gz` (the suite's log).

## Unverified

- Whether the Run redelivered to r2, a second run of the call (`~fnrun/`
  2), was waiting on the end of the first run's record, or was never
  read. Nothing in the kept output says which.
- Whether it comes from load alone. The probe says the disk was not
  the cause.

## To do

- Read why the redelivered `Run` on r2 stayed unprocessed while the
  caller waited for an end, and fix it, or show it is the check's.

## Log

- 2027-01-01: filed by agent-459, from ticket 509's Cluster suite: a
  failure no ticket held.
