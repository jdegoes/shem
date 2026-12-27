---
id: 250
title: "Shem: actor status, with the code revision (S9)"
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

Overview, Actors and checks need each actor's status (`unreadable`, `defect` or
`ok`; held, activity and pending inputs as their own fields) and its current
code revision (on Golem from Golem's metadata without an `inspect`), which also
confirms a job's canary.

## Expected

- S9 per the map.

## Plan

- Part of #187 (the umbrella).
- Depends on: #240 (a turn journal on `shem dev`), #258 (serve each actor's code
  revision), #261 (read an agent's revision and queued update without an
  inspect).
- Map items: S9 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Laws tested on every provider: status matches inspect, reading it never wakes
  or updates an actor.
- The Shem guide and the website document it, with its route, CLI and MCP tool.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
