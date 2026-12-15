---
id: 33
title: SQLite and memory never suspend an idle actor
state: open
kind: bug
area: [core, provider-sqlite, provider-memory]
assignee: unassigned
created: 2026-12-15
updated: 2026-12-15
decisions: [391, 465]
resolution: null
closed_by: null
---

## Problem

The home page says actors suspend to zero when idle: beyond what the
provider itself needs, an actor doing no work eventually takes no CPU
and no memory (decision 465). Effect Cluster passivates idle entities
(`maxIdleTime` in `shem-cluster/src/shem-cluster.ts`), and Cloudflare and
Golem evict idle objects and agents. On memory and SQLite, `ShemRuntime`
(`shem/src/shem/internal/runtime.ts`) adds each actor it touches to its
`running` map and never removes an idle one, so memory grows with every
actor ever used in the process.

## Expected

An actor with no open work (no invocation in progress, no pending
request or stream; a timer alone may wait in the store) is dropped from
memory after an idle time, and restored from its snapshot on its next
message, as on the other providers. On the memory provider, where the
store is itself memory, the snapshot stays but the running engine goes.

## Plan

Track the last activity per running actor; after an idle time with no
open work, remove it from `running` (its snapshot is already in the
store); restore on next use through the existing restore
path. Keep timers in the store so a due timer restores its actor.

## Done when

- A test shows an idle actor leaves `running` and comes back with its
  state on its next message, on memory and SQLite.
- The provider property suite still passes.
- The guide's Durability section and the website's Providers overview
  say idle actors suspend on every provider.
