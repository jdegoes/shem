---
id: 277
title: "Console core: the checks engine (C21)"
state: open
kind: feature
area: [console]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [509, 512, 784, 818]
resolution: null
closed_by: null
---

## Problem

C21's rules (a query, a severity, bounds), their counts and matches, forks left
out (`forked:yes`), evaluated within C11's budgets, are logic both hosts and the
check export need. The fixture's `attempt:unanswered` check (`web-196`) is not
among C21's rules: reconcile the two first.

## Expected

- The engine in core with its rule definitions shared through the project file.

## Plan

- Part of #187 (the umbrella).
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue), #199 (the query language), #275 (live data, refresh after
  writes, and polling budgets).
- Gains with (works without, and adds what each brings when it lands): #250
  (actor status, with the code revision), #240 (a turn journal on `shem dev`).
- Map items: C21 (`research/console-functionality.md`).
- Guide sections: "7 Checks (C21, C22)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Unit tests per rule over the sample application's story.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
