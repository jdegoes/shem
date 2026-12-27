---
id: 251
title: "Shem: server-side queries over actors and calls (S10)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [502, 784]
resolution: null
closed_by: null
---

## Problem

`actors` and `calls` filtered by status, mode, version and state paths, paged;
listing stays an admin path (decision 502).

## Expected

- S10 with its own filter syntax; the console translates its query language to
  it.

## Plan

- Part of #187 (the umbrella).
- Map items: S10 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Laws tested on every provider: a filtered page equals the client-side filter
  of the full list.
- The Shem guide and the website document it, with its route, CLI and MCP tool.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
