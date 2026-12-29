---
id: 311
title: "Cluster: start-bound's FCB2 calls end Unavailable or interrupted instead of answering"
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
`agent-a823-logs`), FCB2 (`code/shem-cluster/test/start-bound.ts`)
failed 15 times. 9 were its bound (ticket 292). The other 6 were
"Expected values to be strictly deep-equal": calls ended "sbrun:
Unavailable: the actor sbrun (no runner opened the call ...)", "(no
runner answered ...)", "(the store refused it ...)" or "InterruptError:
All fibers interrupted without error" where an answer was expected. This
is a different failure from 292's: the calls did not answer at all.

**Class:** pending the isolated run. Each file is run alone on an idle
machine, one build of main, right after ticket 143 lands (`iso1.sh`). A
file that fails alone is a real bug; one that passes alone is load.

## Expected

Every FCB2 call whose shard is handed on answers once the shard is
taken.

## Plan

Find why a handed-on call ends Unavailable or interrupted (a bound too
short for the hand-on, or a real loss) from the calls' own records.

## Done when

- FCB2 passes in full runs with no call ending Unavailable or
  interrupted.

## Log

- 2026-12-28: filed with Cluster's converted known-fail list (decision
  867), which lists each of its ways by its words until it is fixed.
