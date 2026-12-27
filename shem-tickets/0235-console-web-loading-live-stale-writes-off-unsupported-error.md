---
id: 235
title: "Console web: loading, live, stale, writes-off, unsupported, error and empty states (C40)"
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

G-UI's "States every screen handles": loading skeletons that say what they wait
on (Cancel after 8 s), live and stale (gold after the stale time, saying when it
last updated), writes off, unsupported (never an empty table), errors per card
with Retry and Copy details, and empty states that say what fills them.

## Expected

- Every screen handles every state from shared components; a live list holds its
  cursor.

## Plan

- Part of #187 (the umbrella).
- Depends on: #195 (the frame).
- Map items: C40 (`research/console-functionality.md`).
- Guide sections: "States every screen handles"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- The walk forces each state on each screen through backend fault injection.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
