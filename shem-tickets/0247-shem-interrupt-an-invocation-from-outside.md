---
id: 247
title: "Shem: interrupt an invocation from outside (S6)"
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

Interrupting an invocation an actor serves, by its handle, with
`Invocation.cancel`'s answer and law (`{cancelled, end}`), cascading as an
interrupt inside does. Ticket 70 covers a submitted call's receipt only.

## Expected

- S6 per the map.

## Plan

- Part of #187 (the umbrella).
- Map items: S6 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Laws tested on every provider: the answer and cascade match an interrupt from
  inside.
- The Shem guide and the website document it, with its route, CLI and MCP tool.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
