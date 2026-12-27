---
id: 245
title: "Shem: retry a defect attempt, submitted, under the attempt's key (S4)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [481, 714, 720, 747, 762, 780, 784, 813, 818]
resolution: null
closed_by: null
---

## Problem

Retry re-invokes a journaled defect attempt's method with the same argument as a
submission under a handle derived from the actor and the attempt (with
`--current`, the expected turn too). It runs under the attempt's own invocation
key, past the actor's kept end for that key: a bypass of the actor's table of
calls by key (decision 714) that Shem does not do today. The retry's end
replaces the kept end. Under a given key its requests are answered from the
callees' tables (decision 818); under a key that was not given they run again
(decision 720; the console's keyless-retry decision, which amends 818 (on the
console branch in round 31, numbered when it lands on main)). Whether that case
should change is S16, which does not block this.

## Expected

- S4 per the map on every provider, memory included (it has Retry; it has no
  "Retry anyway", decision 747).

## Plan

- Part of #187 (the umbrella).
- Depends on: #240 (a turn journal on `shem dev`).
- Map items: S4 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Laws tested on every provider: a double click, a bulk job or a redelivery
  applies it once, a given key's requests are not rerun, a keyless attempt's
  are, the end replaces the kept end.
- The Shem guide and the website document it, with its route, CLI and MCP tool.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
