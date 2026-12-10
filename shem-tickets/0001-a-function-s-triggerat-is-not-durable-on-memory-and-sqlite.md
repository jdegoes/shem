---
id: 1
title: "A function's triggerAt is not durable on memory and SQLite"
state: open
kind: bug
area: [core, provider-memory, provider-sqlite]
assignee: main-18
created: 2026-12-10
updated: 2026-12-10
decisions: [391]
resolution: null
closed_by: null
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
