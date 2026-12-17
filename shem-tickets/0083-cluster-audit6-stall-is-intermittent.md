---
id: 83
title: "Cluster's audit6-stall check fails intermittently"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-17
decisions: [497]
resolution: null
closed_by: null
---

## Problem

`code/shem-cluster` `audit6-stall` fails intermittently, on main and on
branches. Measured: 2 failures in 16 runs alone on stream-end-waits, plus its
suite run; 14 of 14 alone on main, but a failure in main's suite run. Every
other Cluster file that fails under the full suite passes alone.

Suspected cause (unverified): The test stops (SIGSTOP) the caller process,
`audit6-caller.ts`, a runner that holds no shards but shares the SQLite file.
It may be stopped while holding SQLite's write lock (an open write transaction
or the WAL write lock) during its `~protocol`, `~owner` or lease writes. The
test runner's own writes (`~protocol`, `~owner`, the record's fence) then wait
on `busy_timeout`, and the fence stalls past its handshake.

## Expected

The check passes every time, alone and in the suite. If a stopped process that
holds the store's write lock can stall every other runner, that is a Shem bug
(a liveness hole on Cluster), not a test artefact, and the store must bound it.

## Plan

Trace which process holds the lock at the moment of the stop; confirm or
refute the hypothesis; then fix the cause, with a check that stops a runner
mid-write deterministically and a mutant.

## Done when

- The cause is proven, fixed and checked with a mutant.
- `audit6-stall` passes 50 of 50 runs alone and in the full suite.
