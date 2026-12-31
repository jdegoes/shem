---
id: 433
title: "Console web: the sidebar's counts lag the Actors list's arrivals"
state: closed
kind: bug
area: [console-web, console]
assignee: console-actors-counts
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: fixed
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
- 2026-12-31: fixed on the console-actors-counts branch from land-train
  e0a11bebf (432 and 431 in it). The Actors list's `arrivals`
  (`src/core/actor-list.ts`) is now `arrivals(provider)`. It batches
  the events stream it already reads (256 wires or 50 ms, as before)
  and taps each batch with 432's `countsFollower(provider)`
  (`src/core/counts-follow.ts`, unchanged), and its `init` wires are
  still the rows that arrive. So the sidebar's counts follow the
  list's own stream: one invalidation of `COUNTS` per 2 s at most, and
  only where the provider's listing is cheap. There is no second
  connection and no second copy of the invalidation. The subscription's
  key names the provider (`arrivals:<provider>`).
- 2026-12-31: the walk, `test/system/web/actors-counts-shop.walk.ts`,
  at 1440 by 900 over the shop seed. With all actors listed, an order
  is created from the CLI. "1 new · show" must show, and the sidebar's
  order count must rise by one, each within 2 000 ms of the create
  (decision 1136's budget). Then `n` must show the row. Before the fix
  it failed: "the sidebar's order count is 30 2000 ms after the
  create, not 31 (the list's banner showed at 423 ms): expected null
  to not equal null". After it, it passes.
- 2026-12-31: tiers, from `git diff --name-only e49847b24 HEAD`:
  `src/core/actor-list.ts` (the Actors list's core), the new walk,
  the Shem guide, the website's CLI guide and `README.md`. As the
  lead named for this ticket under decision 1126 (the list's core and
  its web host): unit, web and parity, each once through `node
  test/run.mjs --repeat <tier> 1`, and the seven integration files
  that mount or import the list (`actors-list`, `first-slice`,
  `frame`, `live-data`, `harness`, `query`, `settled`). Unit exited 0
  (524 passed, 1 skipped), web 0, parity 0 and integration 0 (42
  passed, 1 skipped, 4 todo). Merging main e49847b24 brought only
  `AGENTS.md`, `DECISIONS.md` and `README.md`, so no rerun. The
  website's `npm test` exited 0 (42 pages, 0 broken links) and
  `markdownlint .` exited 0 on the merged tree.
- 2026-12-31: on main, the console's lead ran the tiers the branch's
  hand selection had missed. That selection followed the import graph,
  which misses tests that spawn the console (ticket 437's finding). The
  tui tier on a8ab3cf0e exited 0 (75 s). The full integration tier on
  57df96145, which adds only decision 1128 to a8ab3cf0e, exited 0
  (261 s).
