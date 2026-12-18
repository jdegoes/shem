---
id: 101
title: "A departed caller's call may run to completion; only an explicit cancel interrupts"
state: open
kind: task
area: [semantics, provider-golem, provider-cloudflare, provider-cluster]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-17
decisions: [509]
resolution: null
closed_by: null
---

## Problem

Decision 509 drops the guarantee that a call is interrupted when its caller
goes away. On Golem it costs, per call with a reader, the caller lease, the
writer's watch looks (waker and actor invocations, metadata reads), the
reader's polls and a worker's starter checks (research/shem-golem-helper-audit.md,
"What Shem's semantics force"), and it rests on polling because Golem has no
event when an agent ends (G51) and runs no finalizers on a dropped HTTP
request (G53).

## Expected

- The guide and the website: a call is interrupted by an explicit cancel; a
  call whose caller left may run to completion, its answer dropped. A
  provider may still interrupt where that is native and cheap; tests check
  only the guarantee.
- Golem: the caller lease, the watch (`WATCH_PACE`, `WATCH_CAP`, `IN_RUN_CAP`,
  `TELL_AFTER`, `~closed`) and the reader polls are removed, with their
  checks and mutants. Tickets 95 and 97 close as moot or are rewritten.
- Receipts, cancel and bounded caller buffers keep working.

## Done when

- A call on Golem creates no helper and makes no invocation for watching its
  caller (a check counts them).
- Every provider's suite and properties pass.

## Log
