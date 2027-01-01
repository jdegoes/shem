---
id: 308
title: "Cluster: held-bound-http's HB-CH1 times out after its fixed 2 minutes in every full run"
state: closed
kind: test
area: [provider-cluster, tests]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-28
updated: 2027-01-01
decisions: [867, 1096]
resolution: fixed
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
- 2027-01-01: the kept output (seven of my rows' full runs, 12-30 to
  12-31, `t127/rows/l456` to `l488`) says only "TimeoutError: Operation
  timed out after '2m'", at 122 to 128 s, CPU 4.3 to 4.8 s. It passes
  alone in 6 to 8 s. The check now prints each stage. With every
  statement on the writing connection slowed (a test hook sleeping in
  `statement`, as on a loaded disk), main's check passes at 15 ms
  (95 s) and fails at 25 ms exactly as in the full runs ("timed out
  after '2m'", 137 s, CPU 2.6 s): slow, not hung. Most of the time is the
  stage between the client's element and the turn that waits. In it the
  check asked the tally's `total` in a loop. Each call, made from the
  HTTP call's own process, went to the wire ahead of the client's
  element, about 50 calls a stage alone, and on a loaded machine one
  after another they held the element back.
- 2027-01-01: fixed (decision 1096). The check makes no call while it
  waits: the tally's handler tells each new total (`latest`), and the
  provider's `testing.parked` tells a turn waiting. It asks `total` once,
  at the end. Its fixed 2 minutes are gone: each change in what the
  handler read, what waits and the tally is printed, so the runner's
  silence deadline (204 s, stretched by load) bounds a stage that makes
  no progress. At 15 ms a statement it takes 52 s (from 95 s). At 25 ms,
  where main's fails, it passes in 164 s; its longest silence is 116 s.
  That silence is the handler's reads of the 1,000,000-character
  elements on the slowed connection, a few a minute, the provider's
  cost, not the check's.
