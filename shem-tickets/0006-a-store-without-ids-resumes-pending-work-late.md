---
id: 6
title: "A Store without ids resumes pending work late"
state: closed
kind: bug
area: [core, provider-sqlite, provider-cluster]
assignee: main-18
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 397, 398]
resolution: fixed
closed_by: cae9323, c87c464
---

## Problem

On SQLite, a Store that cannot list its actors resumes their pending
requests when an actor is next used, not when its type is hosted; on
Cluster, unsent sends go out only when a message next reaches the actor
(website `providers/memory-sqlite.md`, `providers/cluster.md`, Limits).

## Expected

Pending work resumes when the provider starts, whatever the Store.

## Plan

Require or derive the ids, or record pending work where a restart finds
it.

## Done when

A restart test with an id-less Store sees pending requests and sends
resume without another message; the Limits bullets are removed.

## Log

- 2026-12-10 (memory and SQLite part): Root cause: `LocalSystem.resume`
  (`shem/src/shem/internal/local.ts`) found the actors to restore through
  the store's `ids`; without them it restored none, and an actor re-sent
  its pending requests only when `hostOrThrow` first restored it, on its
  next use.
- 2026-12-10 (memory and SQLite part): Fixed by recording the ids where a
  restart finds them: with a store without `ids`, the system names each
  actor it stores in an entry of its own (`~actor/0`, `~actor/1`, ...,
  numbered with no gaps, written once per actor before its first snapshot
  or its creation's record, so one write per actor, not per turn). A new
  system reads them until the first missing number, and `resume` restores
  the named actors of the hosted type (skipping one named but never
  stored), each re-sending its pending requests. Tests
  `shem/test/unlisted-store.ts` (T6-1 function calls, T6-2 a request to an
  actor type hosted after the restart, T6-3 one index write per actor):
  all three fail before the fix and pass after. The memory and SQLite
  Limits bullet is removed, and the guide and `guides/durability.md` say
  what happens now. A store without `ids` written before this change has
  no index: its actors still resume on first use (the old path is kept for
  them).
- 2026-12-10: The Cluster part is another session's; this ticket stays
  in progress until it lands, and the website's line now names Cluster
  only.
- 2026-12-10: Cluster part fixed. Over a `Store` without `ids`, a turn
  that sends first saves a persisted `Wake` of its own actor in the
  message storage (answered once the sends are handed over), so a
  restarted runner sends them without another message.
  `test/ticket6.ts` (Cluster: triggered sends, and a receipt after a
  stop) failed before. The SQLite part is another session's.
