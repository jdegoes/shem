---
id: 254
title: "Shem: hold and resume an actor (S13)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [739, 747, 749, 784]
resolution: null
closed_by: null
---

## Problem

Hold keeps an actor's inputs undelivered until resumed, letting the signals of
an operator's own invocation pass, with each provider's bound on a caller's
first wait (decisions 739, 747, 749).

## Expected

- S13 per the map.

## Plan

- Part of #187 (the umbrella).
- Map items: S13 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Laws tested on every provider: held inputs are delivered in order on resume,
  an operator's own signals pass, the bound answers the caller.
- The Shem guide and the website document it, with its route, CLI and MCP tool.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
