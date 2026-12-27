---
id: 204
title: "Console web: charts over turns in State (C13's charts)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

C13 draws numeric paths over turns as charts (`chartOverTurns`). The map builds
them last (step 8).

## Expected

- Charts per C13, accessible as a table too.

## Plan

- Part of #187 (the umbrella).
- Depends on: #203 (the State tab, the scrubber and diffs), #241 (the turn
  journal on every provider, its format settled).
- Map items: C13 (`research/console-functionality.md`).
- Guide sections: "4.1 State (C13, C15)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Walk test and an axe pass on a chart.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
