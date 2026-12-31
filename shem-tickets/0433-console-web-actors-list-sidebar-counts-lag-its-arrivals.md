---
id: 433
title: "Console web: the sidebar's counts lag the Actors list's arrivals"
state: open
kind: bug
area: [console-web, console]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 432's agent found this while tracing the Events lag on
2026-12-31. ActorCounts is a Query with a 30 s `refetchInterval`.
COUNTS is invalidated only by a core write, or by `live.ts`'s
`created`. Only the actor detail's LiveView subscribes to `created`.
The Actors list's `arrivals` adds a row for each init wire, but it never
invalidates COUNTS. So after a create the list shows the new actor while
the sidebar's count waits up to 30 s. On main at 4032ef94c this is
unverified by a walk.

Ticket 432 fixes the same lag on Events (decision 1136): there, each
batch's init wires invalidate the type's key and COUNTS.

## Expected

While the Actors list is live, the sidebar's counts follow the same
stream the list already reads, with no second connection, as on Events.

## Plan

- Reuse 432's invalidation, not a second copy of it.
- Part of #187 (the umbrella). Follows #200 and #432.

## Done when

- **System** (`test/system/web/`): over the shop seed, with the Actors
  list open, a create shows its row and the sidebar's count for its type
  within 432's 2 s budget. The walk fails before the fix, and its text
  goes in the Log.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: filed by the console's lead from ticket 432's agent's
  finding. It waits for 432 to land.
