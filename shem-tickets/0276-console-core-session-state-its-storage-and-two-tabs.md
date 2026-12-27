---
id: 276
title: "Console core: session state, its storage and two tabs"
state: open
kind: feature
area: [console]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

The session's write log (for `u` and for rerun answers), the observed tape, "501
disables this write", dialog drafts and saved investigations all need a home;
the mock keeps them in the URL and `sessionStorage`.

## Expected

- Where each lives (backend, job service or browser), how long, and how two tabs
  on one connection stay in step.

## Plan

- Part of #187 (the umbrella).
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue), #191 (`shem console --web`, the local server the browser
  talks to).
- Map items: C40 (`research/console-functionality.md`).
- Guide sections: "The frame"; "Toasts and notifications (The frame)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Tests: undo after a reload; two tabs see one write log.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
