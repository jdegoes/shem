---
id: 462
title: "Cluster: pre-read stays alive on an open MessagePort after its checks, at width 28"
state: closed
kind: test
area: [provider-cluster, tests]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: duplicate
closed_by: null
---

## Problem

In ticket 456's landing run of Cluster's `npm test` at width 28
(2026-12-31, the store's disk saturated), `test/pre-read.ts` printed
PR1 to PR4 ok and was then killed as hung. The runner's report said
"printed nothing for 9 s (deadline 3 s)", with "open handles:
MessagePort x1". The suspicion (the coordinator): ticket 443's worker
does not close when a store's scope ends, so every Cluster user's
process could hang at exit. The log is
`/Users/john/.tmp/t127/rows/l456/cluster-test.log`.

## Expected

A SQLite store whose scope closes leaves nothing of its file open, a
commit in flight included, and a process that used one ends on its own.

## Plan

- Prove it either way with a fail-first check, on an idle disk and on a
  saturated one.
- Time pre-read's last line against its exit.

## Done when

- The check is in the suite with mutants that fail it, and the cause of
  pre-read's report is named.

## Log

- 2026-12-31: filed at ticket 456's landing, ranked top (the
  coordinator).
- 2026-12-31: no leak. `test/store-close.ts`:
  - SC-1: a store closed with a commit held 1.5 s in the worker leaves
    no connection to its file. Its WAL is gone, and another connection
    can take the file out of WAL mode.
  - SC-2: a child process whose store closed so ends on its own, with no
    `process.exit`, 6 to 77 ms after its close.

  Both passed three times on an idle disk, and three times beside 16
  processes making `F_FULLFSYNC` commits on the same disk
  (`/Users/john/.tmp/t127/contender.mjs`), which made pre-read 12 times
  slower. Mutants (`test/store-close-mutants.mjs`): `close-skipped`
  (the store's file never closed) fails SC-1. `close-skipped-worker-held`
  (the same, the worker referenced) leaves SC-2's child running, and
  fails SC-1 and SC-2.
- 2026-12-31: pre-read's cause, from the runner's code
  (`code/shem/test/run-file.mjs`). The runner asks a file silent past
  its deadline for its open handles (SIGUSR2) and then kills it. The
  `[hang-report]` line came before PR4's `ok`: pre-read was silent
  during PR4, whose 21 states each commit on a synced file, and the
  MessagePort was the worker of the store PR4 was still using. Timed
  alone (`/Users/john/.tmp/t127/exit-time.mjs`), pre-read exits 7 to
  9 ms after its last line on an idle disk, in 0.9 s in all. Beside the
  16 flushers it exits 36 to 67 ms after, in 10 to 11 s in all. Its
  manifest deadline, 3 s and kind `cpu`, was measured on an idle disk
  and is stretched only for CPU load, so PR4 on a saturated disk
  outlasts it. That fixed bound with no probe is ticket 457's class,
  and is logged there. Closed as its duplicate: not a bug in the store.
