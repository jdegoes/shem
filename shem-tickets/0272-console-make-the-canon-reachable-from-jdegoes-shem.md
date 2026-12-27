---
id: 272
title: "Console: make the canon reachable from jdegoes/shem"
state: open
kind: docs
area: [docs, console]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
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
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Each ticket's references resolve from jdegoes/shem.
