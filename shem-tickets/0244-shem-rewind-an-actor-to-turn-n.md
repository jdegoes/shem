---
id: 244
title: "Shem: rewind an actor to turn N (S3)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [762, 784]
resolution: null
closed_by: null
---

## Problem

Rewind is S2 with the root state from turn N's journal entry; the turn advances
and history is kept; on Golem the targets are per snapshot inside an invocation
(inherent).

## Expected

- S3 per the map.

## Plan

- Part of #187 (the umbrella).
- Depends on: #242 (an operator turn that sets state).
- Map items: S3 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Laws tested on every provider: the turn advances, history is kept, a rerun is
  answered as S2's.
- The Shem guide and the website document it, with its route, CLI and MCP tool.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
