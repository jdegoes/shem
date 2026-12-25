---
id: 33
title: SQLite and memory never suspend an idle actor
state: closed
kind: bug
area: [core, provider-sqlite, provider-memory]
assignee: agent (tickets 125, 134, 33)
created: 2026-12-15
updated: 2026-12-24
decisions: [391, 465, 764]
resolution: fixed
closed_by: a8da4f2f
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

## Log

- 2026-12-24: fixed, decision 764 (727, first given, was taken by the
  Console landing on main). The ticket's pointer was stale: the
  memory and SQLite provider is `LocalSystem`
  (`code/shem/src/shem/internal/local.ts`, its `hosts` map), not
  `ShemRuntime` (`internal/runtime.ts`, the deterministic test driver).
  Now:
  - Each message delivered to an actor marks it active and arms an idle
    sweep for `ShemProvider.IdleTime` later (a `Context.Reference`,
    5 minutes by default, read as the Layer is built).
  - The sweep lets go of each actor idle that long with no open work:
    `ActorHost.idle()` (no invocation it serves, no request it waits on
    but a sleep), nothing for it queued, being delivered, held behind a
    refused delivery or waiting for room, and no elements still to be
    sent a submitted invocation's record. Nothing goes while a write is
    in flight or a drain runs.
  - Letting go is the existing `forget`. On SQLite the store's snapshot,
    saved with the last turn, restores it; on memory its snapshot is kept
    in `suspended` and `hostOrThrow` restores from there (and drops it).
    Timers stay in the provider's timers map, so one due restores its
    actor. `created`, `inspect` and `list` read a suspended actor too.
- Test: `test/ticket33-idle.ts`, on memory, `persistent` over a memory
  store and SQLite with `IdleTime` 100 ms. IDLE1: an idle actor leaves
  memory and its next call finds its state (7). IDLE2: one serving a
  call (waiting on a 600 ms function) stays past its idle time, leaves
  once it has ended, and keeps its state. IDLE3: one let go with a
  `triggerAt` pending is restored by it, the trigger applied once.
- Mutants, `test/idle-mutants.mjs` (in `npm test`), each seen caught in
  its own words: `never-let-go` by IDLE1 ("the idle actor was not let
  go"), `busy-let-go` by IDLE2 ("let go with an invocation open"),
  `memory-not-kept` by IDLE1 ("lost its state"); the self-test (the
  receipt sweep disarmed) left IDLE1 passing.
- Docs: the guide's Durability section (`### Idle actors`), the
  website's Providers overview (`### Idle actors`) and its Memory and
  SQLite page.
- Runs: core `npm test` (all 1282 passed) and `npm run properties`
  (all 227 passed). shem-cloudflare and shem-cluster, reinstalled,
  typecheck and build; neither runs `LocalSystem`. shem-cloudflare's
  `npm test` failed only T71-CF1 (a timer listing under load, ticket
  143; kept at
  `~/.shem-test-failures/test-2026-12-25T04-46-09-840Z-mLXssz`).
  shem-cluster's `npm test` with the change failed 25 suites. Base
  (1ca44637, the same way, at about the same load) failed 21 of the
  same, and none that the change did not. Of the three extra failures,
  ticket67 and ticket70 died of ECONNRESET in the tests' own `fetch`
  (ticket 123). The third, output-gate's CU, runs over the memory
  provider; timed step by step, its body took the same on both (7.0
  to 7.3 s of a fixed 10 s bound), so it is load, not this change.
  Both runs, the logs and the words are in ticket 105.
