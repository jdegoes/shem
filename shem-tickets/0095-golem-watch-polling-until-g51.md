---
id: 95
title: "Golem: remove the writer's watch polling once Golem can notify an agent's end (G51)"
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-17
decisions: [503]
resolution: null
closed_by: null
---

## Problem

A TODO for a missing Golem feature (decision 503). Golem 1.6.4 cannot notify
or wake an agent when another agent ends (G51 in the Golem bug-report
package). A reader that ends normally tells its writer at once (`~closed`),
but a reader that dies without leaving (an interrupted ephemeral router,
which Golem never resumes) can only be noticed by polling. So the writer's
watch polls the reader's metadata, backing off from `ROUTER_SWEEP` to a 60 s
cap, and the function worker's watch fiber and `releaseWhenRead` do the same.

What users see: a call whose reader crashed is interrupted within the cap
(up to 60 s) rather than promptly, unlike the other providers, and a call
that never ends with a crashed reader adds one look to the writer's oplog
per minute.

## Done when

- Golem offers G51, and the polling (`src/watch-pace.ts`'s backoff, the
  `~watch` timers, the worker's watch fiber and `releaseWhenRead`'s loop) is
  replaced by that event; `~closed` stays for normal ends.
- A never-ending call with an interrupted reader adds no oplog entries over
  time, interrupt-prompt is bounded by the event's latency, and
  watch-backoff is replaced by a check that the writer makes no looks.
