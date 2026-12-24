---
id: 95
title: "Golem: remove the writer's watch polling once Golem can notify an agent's end (G51)"
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-17
decisions: [503, 551]
resolution: null
closed_by: null
---

## Problem

A TODO for a missing Golem feature (decision 503). Golem 1.6.4 cannot notify
or wake an agent when another agent ends (G51 in the Golem bug-report
package). A reader that ends normally tells its writer at once (`~closed`),
but a reader that dies without leaving (an interrupted ephemeral router,
which Golem never resumes) can only be noticed by polling. So the writer's
watch polls the reader's metadata, backing off from `ROUTER_SWEEP` to an 8 s
cap (`WATCH_CAP`), and the function worker's watch fiber and `releaseWhenRead`
do the same (`IN_RUN_CAP`, also 8 s). Golem 1.6.4 also runs no guest
finalizer of a router whose HTTP client disconnected (G53), so that router
cannot tell its writer it has gone either.

What users see: a call whose reader crashed is interrupted within the cap
(up to 8 s, after Golem's own 2 s) rather than promptly, unlike the other
providers, and a call that never ends with a crashed reader adds one look to
the writer's oplog every 8 s. The cap is 8 s, not 60 s, by this trade:

| Cap | Worst cancel, long call | Looks a minute, call never ending |
| --- | --- | --- |
| 60 s | ~60 s | 1 |
| 8 s (now) | ~8 s | 7.5 |
| 4 s | ~4 s | 15 |
| fixed 500 ms (before) | 0.5 s | 120 |

## Done when

- Golem offers G51, or fixes G53 so a router's finalizer tells its writer
  (`~closed`), and the polling (`src/watch-pace.ts`'s backoff, the
  `~watch` timers, the worker's watch fiber and `releaseWhenRead`'s loop) is
  replaced by that event or that word; `~closed` stays for normal ends.
- A never-ending call with an interrupted reader adds no oplog entries over
  time, interrupt-prompt is bounded by the event's latency, and
  watch-backoff is replaced by a check that the writer makes no looks.
