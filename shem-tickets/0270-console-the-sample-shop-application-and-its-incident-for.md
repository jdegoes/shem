---
id: 270
title: "Console: the sample shop application and its incident, for tests and docs"
state: open
kind: test
area: [console, tests, docs]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

The mocks tell one story: a `shop` application (order, payment, inventory,
shipment and a `support` harness actor), an incident (23 defects after v14,
fixed by v15), and the staging, golem-dev and cluster connections with their own
stories and the six scenes. Tests, screenshots and docs need it real, with the
fixture's laws (`invariants.mjs`) holding.

## Expected

- A sample application in `code/` and a deterministic seeding script per
  connection's story.

## Plan

- Part of #187 (the umbrella).
- Depends on: #240 (a turn journal on `shem dev`), #258 (serve each actor's code
  revision).
- Guide sections: "The sample application and its incident"; "The fixture"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- The acceptance tests and docs screenshots use it; its laws are tested.
