---
id: 14
title: "A function's triggerAt is not durable on Cluster, Cloudflare and Golem"
state: closed
kind: bug
area: [core, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 400, 401, 402]
resolution: fixed
closed_by: 7769115, 8df2a7c, 64caecf
---

## Problem

`Fn.client(F).triggerAt` hands the call to the provider's optional
`triggerFunction` (`Provider` in `shem/src/shem/internal/launch.ts`),
which memory and SQLite offer since ticket 1: they keep the call in their
store until it has ended. Cluster, Cloudflare and Golem do not offer it,
so there the call still runs in the caller's process (a fiber sleeping
until its time), and a restart before then loses it. An actor client's
`triggerAt` is kept on every provider.

## Expected

A function's `triggerAt` survives a restart on every durable provider, as
on SQLite.

## Plan

Implement `triggerFunction` in each provider: keep the call with the
provider's durable work (Cluster's message storage, a Durable Object's
alarm, a Golem agent's scheduled invocation) and run it when due, until it
has ended, at least once with its key.

## Done when

Each provider's restart test schedules a function `triggerAt`, restarts,
and sees it run once; the line in the website's "What differs between
providers" is removed.

## Log

- 2026-12-10: Filed while fixing ticket 1 (memory and SQLite). The number
  may need changing if a concurrent session took 14.
- 2026-12-10: Cluster part fixed. `ShemCluster.provider` offers
  `triggerFunction` and `implemented`: the call is a persisted `RunAt`
  (Cluster's `DeliverAt`) to its own `ShemFn` entity, saved before
  `triggerAt` returns and answered once the call has ended, so it runs
  after a restart, at least once, with its key; it runs through the
  caller's implementation if made on that runner, else the runner's,
  waiting until there is one; at its time a `Due` makes the entity's
  runner read its due messages, so it starts on time.
  `test/ticket14.ts` (shem-cluster) checks a restart before its time, a
  restart with no implementation, a restart while it runs, an
  interceptor, and timeliness; the first four failed before. Cloudflare
  remains.
- 2026-12-10: Golem's part fixed. A function implementation running in a
  `ShemFunction` worker now sees a provider of the worker's own whose
  `triggerFunction` schedules a Golem invocation (`run`) of a new worker
  agent at the call's time, carrying the call's wire, its key, and the
  place of the implementation the caller saw among those the worker built
  (`implemented`), so the new worker, building the same Layer, runs that
  one. Golem keeps the schedule and the worker until the call has ended.
  `shem-golem/scripts/trigger-at.mjs` (run by `test.sh`):
  `trigger-at-kept` (runs once, with its key, at its time, after its
  caller's agent was deleted) and `trigger-at-crash` (a run whose worker
  is crashed with `golem agent simulate-crash` goes on to its end, once,
  with its key) both failed before (the first never ran; the second ran
  in its caller's agent and stopped at the crash) and pass. Cloudflare
  remains.
- 2026-12-10: Cloudflare fixed. Effect code runs on Cloudflare inside a
  function object (a function's implementation), whose `functions` Layer
  was built with no provider, so `Fn.client(F).triggerAt` slept in that
  object's memory. The Layer is now built over a provider of the object's
  own offering `triggerFunction` (and `implemented`): the call is stored
  in the object (`ftrig:`) with its time and the alarm set for it; when
  due the alarm makes it a kept call (`fcall:`), run until it has ended,
  re-run by the watchdog if an eviction cuts it off (same key), through
  the caller's implementation while the object lives, else the one built
  under its name; with none, it is held. `test/ticket14-trigger-at.mjs`
  (Miniflare) fails before and passes after: eviction before its time,
  eviction mid-run, a full restart. Every provider now keeps it.
