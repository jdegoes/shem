---
id: 404
title: "`shem events` reports no `init` for an actor created over HTTP"
state: open
kind: bug
area: [shem, console]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [949]
resolution: null
closed_by: null
---

## Problem

Found while building ticket 275 (live data). Over #331's throwaway
`shem dev` (SQLite), a client followed the unscoped events stream
(`GET /?events`) while `shem create counter start:=7` ran beside it.
The create answered `{"key":"create:..."}`, and in the 2 s that
followed the stream sent no line at all. A `shem call` on another
counter right after sent its `invoke` and `end` lines on the same
stream at once. Not yet checked: whether the new actor's `init` comes
with its first call instead, and what the other providers send.

Ticket 68 says the local system reports `init`. The console leans on
it twice: the Actors list's "N new" arrivals (`arrivals` in
`src/core/actor-list.ts`) and the live counts of the sidebar, the
header and Checks (`created` in `src/core/live.ts`). Both hear only
`init` wires. So an actor created from outside the console (the CLI,
another console, an actor) shows only on the next read, or when R reads
again. A create made through the console invalidates the counts itself.

## Expected

- A create puts an `init` line on the events stream as it lands, or
  the guide and the HTTP page say which event marks a new actor.
- The console's arrivals and counts then follow a create made
  elsewhere with no change on their side.

## Plan

- Reproduce with a test in `code/shem` first: follow `GET /?events`,
  create over HTTP, and expect the `init` line.
- Then make it true on every provider that serves events, or document
  the event that does mark a new actor.

## Done when

- A Shem test shows a create's `init` on the events stream on each
  provider that serves events.
- `code/shem-console`'s live-data system walks (on web and on TUI)
  see a CLI create in the counts without pressing R.
