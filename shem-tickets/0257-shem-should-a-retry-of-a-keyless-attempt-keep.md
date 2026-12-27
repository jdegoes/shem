---
id: 257
title: "Shem: should a retry of a keyless attempt keep its requests by key? (S16)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [714, 720, 780, 784]
resolution: null
closed_by: null
---

## Problem

S16 is answered for a key the caller gives (decisions 714, 720, 780) and open
for an invocation that was not given one: its requests derive from a key it ran
under but was not given, which decision 720 keeps from being one call per key,
so a retry sends them again. The console guards it with a typed key meanwhile
(the console's keyless-retry decision, which amends 818 (on the console branch
in round 31, numbered when it lands on main)).

## Expected

- John decides: S4 keeps the first run's requests by key for that case, or the
  console keeps its guard.

## Plan

- Part of #187 (the umbrella).
- Map items: S16 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- The decision is logged; S4, the Retry dialog and its guard follow it.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.

## Log

- 2026-12-27: blocked on John's decision (the map's S16).
