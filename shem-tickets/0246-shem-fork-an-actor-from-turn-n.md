---
id: 246
title: "Shem: fork an actor from turn N (S5)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

A fork is a new actor of the same type under a fresh `create:` key with the
source's constructor argument and turn N's root state, no mode, machines, calls,
serving, outbox or timers, held from birth (S13); dead handles are kept. Its
isolation from its source's peers is still to decide.

## Expected

- S5 per the map.

## Plan

- Part of #187 (the umbrella).
- Depends on: #240 (a turn journal on `shem dev`), #254 (hold and resume an
  actor).
- Map items: S5 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Laws tested on every provider: the fork shares no machinery with its source,
  its handles are dead, it starts held.
- The Shem guide and the website document it, with its route, CLI and MCP tool.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
