---
id: 259
title: "Shem: list the runners serving an application, with their leases (for C47)"
state: blocked
kind: feature
area: [core, provider-cluster, provider-sqlite, provider-memory]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

C47 shows each runner's process, protocol, running revision and last lease
renewal. S17 gives only the revision; no route lists runners or their leases,
and the map has no S-number for it.

## Expected

- A route, CLI and MCP tool listing runners where the application owns them
  (memory, SQLite, Cluster), answering "the provider's" elsewhere; an S-number
  added to the map.
- Each runner's actors and shards, so Runners can open them.

## Plan

- Part of #187 (the umbrella).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Laws tested on memory, SQLite and Cluster: a stopped runner reads gone after
  10 s.
- The Shem guide and the website document it, with its route, CLI and MCP tool.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
