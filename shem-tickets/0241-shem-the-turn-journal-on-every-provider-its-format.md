---
id: 241
title: "Shem: the turn journal on every provider, its format settled (S1)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [496, 784]
resolution: null
closed_by: null
---

## Problem

After the developer's loop, S1's format is decided with John and the journal is
kept on every provider with its retention and cost stated (step 5).

It reopens ticket 69 (`shem history`, where kept), and John confirms the
decision 496 point the map raises.

## Expected

- S1 on Cluster, Cloudflare and Golem (from its oplog), the format settled.

## Plan

- Part of #187 (the umbrella).
- Depends on: #240 (a turn journal on `shem dev`), #258 (serve each actor's code
  revision).
- Map items: S1 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Laws tested on every provider: as the first step's, plus retention and its
  documented cost.
- The Shem guide and the website document it, with its route, CLI and MCP tool.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
