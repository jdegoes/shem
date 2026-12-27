---
id: 242
title: "Shem: an operator turn that sets state (S2)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [758, 760, 762, 780, 784, 818]
resolution: null
closed_by: null
---

## Problem

Edit needs an input carrying a root state, the turn it expects and a message id
(derived from the actor, the expected turn and the diff's digest, decision 760),
delivered like any input, refused when the actor has moved past the expected
turn (decision 758), answered from the journal when run again (decision 762).

## Expected

- S2 per the map.

## Plan

- Part of #187 (the umbrella).
- Depends on: #240 (a turn journal on `shem dev`), #248 (serve an
  implementation's state Schema).
- Map items: S2 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Laws tested on every provider: refused past the expected turn, a rerun
  answered not reapplied, dead handles allowed, machinery untouched.
- The Shem guide and the website document it, with its route, CLI and MCP tool.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
