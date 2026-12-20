---
id: 101
title: "A departed caller's call may run to completion; only an explicit cancel interrupts"
state: open
kind: task
area: [semantics, provider-golem, provider-cloudflare, provider-cluster]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-19
decisions: [509, 512]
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

- 2026-12-19, coordinator: ticket 32's audit against decisions 509 and 512
  found two existing checks that require a departed caller's call to be
  interrupted. Both are this ticket's to change:
  - Golem `scripts/watch-events.mjs` (lines 136–140), `watch-cancel-prompt`:
    the caller drops its connection (not a cancel), and the check requires
    the call interrupted within a bound. Rewrite it as an explicit-cancel
    check, plus a check that a departed caller's answer is dropped and
    nothing leaks.
  - Cloudflare `test/reconnect-bounds.mjs` (line 133), RB-CF3: it requires
    that a lapsed caller's call never reaches its end. Keep "nor runs
    again"; drop "never reaches its end".
- 2026-12-19, coordinator: interrupting the fiber that awaits a call is an
  explicit cancel in Effect's model, so core `properties/lifetimes.ts`
  (lines 532 and 773) stays as it is.
