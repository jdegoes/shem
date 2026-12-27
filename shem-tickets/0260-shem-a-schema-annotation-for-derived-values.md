---
id: 260
title: "Shem: a Schema annotation for derived values (for Edit and bulk patch)"
state: blocked
kind: feature
area: [core]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

Edit shows derived values beside a field (`sum(lines) = 61.00`) and bulk patch
can set a path to its derived value; Shem has no annotation that declares one.

## Expected

- An annotation on a state Schema field naming its derivation, served with S7;
  an S-number added to the map.

## Plan

- Part of #187 (the umbrella).
- Depends on: #248 (serve an implementation's state Schema).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Laws tested on every provider (a Schema matter): the served derivation
  evaluates as the annotation says.
- The Shem guide and the website document it, with its route, CLI and MCP tool.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
