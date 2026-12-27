---
id: 218
title: "Console web: Export, one actor and bulk"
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

`E` and the actor's More › Export write an actor's state or history as a file;
bulk Export does so over marked rows or a query (C29).

## Expected

- Export per G-UI, one and bulk.

## Plan

- Part of #187 (the umbrella).
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #203 (the State tab, the scrubber and diffs).
- Map items: C29 (`research/console-functionality.md`).
- Guide sections: "4 Actor detail (C12)"; "Bulk and job dialog (§5.4)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Walk tests; the files match the actors' state.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
