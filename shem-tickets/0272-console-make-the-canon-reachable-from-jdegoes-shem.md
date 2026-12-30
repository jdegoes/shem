---
id: 272
title: "Console: make the canon reachable from jdegoes/shem"
state: open
kind: docs
area: [docs, console, console-tui]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915]
resolution: null
closed_by: null
---

## Problem

jdegoes/shem holds `code/` only, so these tickets' references to `research/` and
`console/mocks/` dangle there, and implementers outside the working repository
cannot reach the mocks or the guide.

## Expected

- The canon (guide, map, use cases, mocks and shots) published where
  jdegoes/shem can link it, kept in sync by `scripts/push-shem.sh` or the
  website.

## Plan

- Part of #187 (the umbrella).
- After #189; before the first ticket closes that cites the canon from
  jdegoes/shem.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Each ticket's references resolve from jdegoes/shem: a link check (proposed
  `code/shem-console/test/unit/canon-links.test.ts`, under `npm test`) reads
  every `research/` and `console/mocks/` path the tickets cite and fails on one
  that does not resolve where it is published.
