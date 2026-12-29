---
id: 312
title: "Cluster: a call on a runner that was not killed ends interrupted"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-28
updated: 2026-12-28
decisions: [867]
resolution: null
closed_by: null
---

## Problem

In the 28 full Cluster runs kept from 2026-12-24 23:57 to 2026-12-28
19:01 (in `/Users/john/.tmp`: `t126-logs`, `t127` and
`agent-a823-logs`): ticket27's "Fwd aN.relay, not on rN, ended
interrupted" 9 times, ticket27-end's "Fwd eN.relay, not on rN, ended
interrupted" 3 times, audit4-end-kill's "Sender sN.send was not
answered: interrupted" 10 times and ticket28's 2 times. Each names a
call that was not on the killed runner and still ended interrupted.

**Class:** pending the isolated run. Each file is run alone on an idle
machine, one build of main, right after ticket 143 lands (`iso1.sh`). A
file that fails alone is a real bug; one that passes alone is load.

## Expected

A call on a runner that lives ends with its run's answer, never
interrupted by another runner's death.

## Plan

Find what interrupts the call (a shard move, a fence, the test's own
stop) from the runners' logs.

## Done when

- No call ends interrupted off the killed runner in those four files
  across full runs.

## Log

- 2026-12-28: filed with Cluster's converted known-fail list (decision
  867), which lists each of its ways by its words until it is fixed.
