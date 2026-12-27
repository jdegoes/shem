---
id: 252
title: "Shem: roles on verifiers, and an audit record of every write (S11)"
state: blocked
kind: feature
area: [core, http]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

Permissions and Audit need verifiers that carry a role (read, operate, admin)
and an audit record of every write route.

## Expected

- S11 per the map.

## Plan

- Part of #187 (the umbrella).
- Map items: S11 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Laws tested on every provider: each route refuses a role below its own, every
  write leaves one record.
- The Shem guide and the website document it, with its route, CLI and MCP tool.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
