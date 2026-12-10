---
id: 1
title: "A function's triggerAt is not durable on memory and SQLite"
state: closed
kind: bug
area: [core, provider-memory, provider-sqlite]
assignee: main-18
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 397]
resolution: fixed
closed_by: cae9323
---

## Problem

`Fn.client(F).triggerAt` runs in the calling process and is not kept in
the store, so a restart before its time loses it. An actor client's
`triggerAt` is kept. Documented as a limit in the website's
`providers/memory-sqlite.md` (Limits).

## Expected

A function's `triggerAt` survives a restart, as an actor's does, on
every durable provider.

## Plan

Store the trigger with the provider's other durable work and run it when
due after a restart.

## Done when

A test schedules a function `triggerAt`, restarts a SQLite provider over
the same store, and sees it run once; the Limits bullet is removed.

## Log

- 2026-12-10: Root cause: `Fn.client(F).triggerAt` (`fnClient`, through
  `oneValueClient` in `internal/launch.ts`) forked a fiber in the caller's
  process that slept until the time; nothing reached the provider or its
  store. Related: a function call an actor triggers (`trigger.<call>`) was
  only queued (`LocalSystem`'s transport kept only wires to actors in the
  store), so a process ending between the actor's snapshot and the call
  lost it; and a stopped `LocalSystem` kept delivering the rest of the
  drain it was stopped in.
- 2026-12-10: Fixed. A provider may offer `triggerFunction` (memory and
  SQLite do): `Fn.client(F).triggerAt` hands it the implementation the
  caller sees, the argument's JSON and the key; `LocalSystem.callAt` keeps
  it as a timer whose wire is the call, released only when the call has
  ended (at least once, same key). Function calls actors trigger are kept
  as triggered requests the same way. After a restart a kept call runs
  through an implementation of its function: registered, given to a host,
  or built over the provider (`Fn.implement` and `Fn.intercept` tell the
  provider, `implemented`); until one is, it waits (a warning after a
  second). The drain stops once the system has. A provider without
  `triggerFunction` runs the call in the caller's process, as before.
- 2026-12-10: Tests `test/fn-trigger-at.ts` (T1-1 to T1-6): T1-1 to T1-4
  and T1-6 fail before the fix, all pass after; T1-5 (memory, no store)
  guards the storeless path. Limits bullets removed from the website's
  `providers/memory-sqlite.md`, the caution from `guides/durability.md`,
  the bug's line from `providers/index.md`; the guide's Durability
  section rewritten.
- 2026-12-10: Found while fixing: the same holds on Cluster, Cloudflare
  and Golem (the client is core code), which do not offer
  `triggerFunction` yet, so there `Fn.client(F).triggerAt` still runs in
  the caller's process. This ticket's Done when (SQLite) is met; those
  providers need a ticket of their own (proposed to the merger, not filed
  here to avoid clashing ticket numbers with concurrent work).
