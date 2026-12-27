---
id: 243
title: "Shem: repair an actor whose snapshot does not decode (S2r)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [760, 762, 770, 784]
resolution: null
closed_by: null
---

## Problem

An unreadable actor can only be fixed by a provider write that swaps its stored
snapshot, byte-exact against the old one, for a node encoded with the current
Schemas, which must decode strictly first.

## Expected

- S2r wherever state persists (decision 770).

## Plan

- Part of #187 (the umbrella).
- Depends on: #248 (serve an implementation's state Schema).
- Map items: S2r (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Laws tested on every provider: refused unless the stored bytes match, refused
  unless the new node decodes strictly.
- The Shem guide and the website document it, with its route, CLI and MCP tool.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
