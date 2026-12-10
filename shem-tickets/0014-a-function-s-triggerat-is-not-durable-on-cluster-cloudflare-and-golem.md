---
id: 14
title: "A function's triggerAt is not durable on Cluster, Cloudflare and Golem"
state: open
kind: bug
area: [core, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391]
resolution: null
closed_by: null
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
