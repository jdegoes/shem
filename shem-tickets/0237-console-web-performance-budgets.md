---
id: 237
title: "Console web: performance budgets"
state: open
kind: test
area: [console-web, console]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

The story has 1 284 actors; production may have far more. Only the spike
measures anything.

## Expected

- Budgets, measured in CI: first screen, list virtualisation over 100 000 rows,
  the tail at its cap, State at 2 000 nodes and 1 MB, the bundle's size, and
  scans within C11's limits on Golem and Cloudflare.

## Plan

- Part of #187 (the umbrella).
- Depends on: #189 (spike Effect UI with the actor list, actor detail and live
  tail).
- Map items: C5, C10, C13 (`research/console-functionality.md`).
- Guide sections: "3 Actors (C5, C6, C7, C11, C45, C46)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- A benchmark suite fails when a budget is passed.
