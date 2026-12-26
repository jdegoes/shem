---
id: 159
title: "Cluster on SQLite: a process stopped holding the file's write lock freezes every other writer, and audit5-stall's stop can land there"
state: open
kind: bug
area: [provider-cluster, tests, docs, website]
assignee: unassigned
created: 2026-12-25
updated: 2026-12-25
decisions: [799, 801]
resolution: null
closed_by: null
---

## Problem

Found under ticket 111 (its log, "audit5-stall's cause"), traced alone
with a `node:sqlite` tracer preloaded into each process
(`/Users/john/.tmp/agent-a823-logs/t111/trace.mjs`; traces in
`/Users/john/.tmp/agent-a823-logs/t111/a5trace-*/`).

- A process sharing a Cluster SQLite file that is stopped while it
  holds the file's write lock (SIGSTOP, a debugger, a VM freeze, a long
  pause inside a commit) blocks every other process's writes. SQLite
  cannot take the lock from it, and the kernel holds it until the
  process resumes or dies. With the caller of `test/audit5-stall.ts`
  stopped holding it, the host made 14,301 statements in 14 s, every one
  refused "database is locked" (9,205 `BEGIN IMMEDIATE`, its heartbeat
  refresh's transaction among them), and after the lease less its
  margin (12 s) it dropped all 300 shards ("lease lapsed ... confirmed
  none of 300 shard(s) within 12000 ms"). No write is unsafe (fencing).
  Nothing recovers until the holder resumes or dies.
- `test/audit5-stall.ts` stops its caller as soon as the call's record
  and lease are in the file, wherever the caller is. A stop inside a
  write gives the failure above, "did not hear interruption (done)":
  about 1% of the time idle (two writes a second of 5 to 8 ms), and
  about half the full suites on a loaded machine (8 of 16 runs labelled
  base or main failed it), where commits take hundreds of milliseconds
  (ticket 113).

## Expected

- audit5-stall checks what it means to: a caller stalled past its lease,
  not holding the file's write lock. Its stop never lands inside a
  write, whatever the machine's load.
- The limit is a stated law, checked: a writer stopped holding the
  file's write lock freezes the file's other writers and their leases.
  Once it resumes, every runner holds its shards again within a bound
  derived from the sharding settings, and no write is lost or doubled.
- Stated under Limits in `code/shem-cluster/README.md` and on the
  website's Cluster page, as decision 799 rules: Cluster on SQLite is
  for one node, and what one file cannot give is a stated limit, not
  engineered around.

## Plan

- audit5-stall: after `SIGSTOP`, probe the file's write lock from the
  test's own connection (`BEGIN IMMEDIATE` at `busy_timeout` 0, then
  `ROLLBACK`). If it is held, `SIGCONT` and stop again, until the stop
  lands outside a write.
- A law check: two runners on one file, a writer process holding the
  write lock (`BEGIN IMMEDIATE`) stopped past the lease; the runners'
  shards lapse; resumed, every runner holds its shards again within the
  derived bound; a stream of counted writes made across it is applied
  once each (none lost, none doubled). A mutant (a runner that never
  re-acquires a shard dropped that way), caught.
- Docs: Limits in `code/shem-cluster/README.md`, the website's Cluster
  page, and the guide if it states the provider's limits.

## Done when

- audit5-stall passes in two full Cluster runs, and its probe is shown
  to have retried in a forced run (a caller made to hold the lock).
- The law check and its mutant are in Cluster's `npm test`.
- The limit is stated in both places, and the website's `npm test`
  passes.
