---
id: 308
title: "Cluster: held-bound-http's HB-CH1 times out after its fixed 2 minutes in every full run"
state: open
kind: test
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-28
updated: 2026-12-28
decisions: [867]
resolution: null
closed_by: null
---

## Problem

HB-CH1 (`code/shem-cluster/test/held-bound-http.ts`) failed in all 28 of
the 28 full Cluster runs kept from 2026-12-24 23:57 to 2026-12-28 19:01
(in `/Users/john/.tmp`: `t126-logs`, `t127` and `agent-a823-logs`): 25
with "TimeoutError: Operation timed out after '2m'", 3 with the file
hung. The check has a client over a runner's HTTP port that does not
read, and expects the actor's turn to be held back and then go on as it
reads. Within its fixed 2-minute bound it never did.

**Class:** pending the isolated run. Each file is run alone on an idle
machine, one build of main, right after ticket 143 lands (`iso1.sh`). A
file that fails alone is a real bug; one that passes alone is load.

## Expected

HB-CH1 ends with the turn let go as the client reads, judged by state,
not by a fixed 2 minutes.

## Plan

Find whether the turn is never released (a real bug) or slower than the
fixed bound allows, and derive the bound from its sources.

## Done when

- HB-CH1 passes in full runs and alone, with its bound derived term by
  term.

## Log

- 2026-12-28: filed with Cluster's converted known-fail list (decision
  867), which lists each of its ways by its words until it is fixed.
