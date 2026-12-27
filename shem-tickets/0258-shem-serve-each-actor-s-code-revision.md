---
id: 258
title: "Shem: serve each actor's code revision (S17)"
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

Deploys, job gates, status and runners need a fingerprint of the deployed
definition (per handler and Schema, with a whole-definition digest) or a version
label, recorded with each stored turn, and a host-level running revision.

## Expected

- S17 per the map.

## Plan

- Part of #187 (the umbrella).
- Map items: S17 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Laws tested on every provider: the revision changes exactly when a handler or
  Schema does.
- The Shem guide and the website document it, with its route, CLI and MCP tool.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
