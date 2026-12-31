---
id: 447
title: "Core: the shared SQLite store commits with synchronous = full on the server's event loop"
state: open
kind: bug
area: [core, provider-sqlite]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

Core's shared SQLite store (`sqliteStore` in
`code/shem/src/shem/internal/launch.ts`, ticket 304) writes on a
`node:sqlite` connection with `pragma synchronous = full`. `node:sqlite`
is synchronous, so each commit's write and fsync run on the event loop
of the process that serves it (a `shem serve`, a test's host). While the
disk is busy, the loop stops for the whole flush: no HTTP answer, no
timer, no heartbeat.

This is the flaw ticket 443 found in Cluster's store, where it is worse
(`fullfsync = 1`). The measurements are on John's machine, 2026-12-31,
with probe scripts beside 16 processes committing in a loop with
`F_FULLFSYNC`:

- A commit every 200 ms on the loop stalled the loop up to 525 ms.
- With `synchronous = normal` and the WAL flushed by an async
  `fs.fsync` off the loop, the loop still stalled up to 424 ms: the
  WAL `write()` itself blocks behind other processes' flushes.

Core's store uses plain fsync (no `fullfsync`), which is cheaper on
macOS, so its stalls should be shorter. That is inferred, not measured
for this store.

## Expected

A store write never stops the event loop for its IO: the loop keeps
answering while a commit waits for the disk. Durability is unchanged
(a commit is on disk before it is answered).

## Plan

- Measure first: core's suites beside the same fsync hogs, with a
  loop-stall recorder preloaded (as in ticket 443).
- If it stalls, move the write connection off the loop as ticket 443
  does for Cluster (a worker that owns it), reusing that design.

## Done when

- A test shows the loop answering, within its bound, while a commit is
  held, with a mutant that commits on the loop again.
