---
id: 310
title: "Cluster: the crash tests' controls never reach their kill point, so the run they test never happens"
state: open
kind: test
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-28
updated: 2026-12-30
decisions: [867]
resolution: null
closed_by: null
---

## Problem

In the 28 full Cluster runs kept from 2026-12-24 23:57 to 2026-12-28
19:01 (in `/Users/john/.tmp`: `t126-logs`, `t127` and
`agent-a823-logs`): ticket30 failed in 28, 27 of them with "the control:
r1 did not die after refusing an actor's end (still running)".
ticket27-end's control failed with "r1 did not die at a run's end (still
running)" 10 times and "no call heard every element of its run on r1
before r1 died at a run's end" 7 times. ticket31's control failed with
"r1 never died after saving a turn that heard a later run" and "no call
ran again", and audit4-end-kill's with "no child refused a run's end" 4
times. Each test kills a runner at a chosen point; its control checks
that the point was reached, and it was not.

**Class:** pending the isolated run. Each file is run alone on an idle
machine, one build of main, right after ticket 143 lands (`iso1.sh`). A
file that fails alone is a real bug; one that passes alone is load.

## Expected

Each control reaches its kill point in every run, so each test tests the
crash it names.

## Plan

Find, per test, why the runner never reaches its kill point (the hook
not hit, or hit after the control's wait) and fix the hook or the wait.

## Done when

- No control fails in ticket30, ticket27-end, ticket31 or
  audit4-end-kill across full runs.

## Log

- 2026-12-28: filed with Cluster's converted known-fail list (decision
  867), which lists each of its ways by its words until it is fixed.
- 2026-12-30: a related way, filed as ticket 407: ticket27's control found
  no call ran on a child runner under saturated storage (t315-land16).
