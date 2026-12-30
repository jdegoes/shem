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

- **Unit:** each ticket's references resolve from jdegoes/shem: a link check
  (proposed `code/shem-console/test/unit/canon-links.test.ts`, under `npm
  test`) reads every `research/` and `console/mocks/` path the tickets cite and
  fails on one that does not resolve where it is published.
- **Integration:** the same check over the tree `scripts/push-shem.sh` publishes
  (`git archive` of `code/` without `code/tool-composition/`, unpacked to a
  temporary folder): every cited path resolves there.
- **System:** the console does not use the canon at runtime, so an end to end
  over that published tree: in its temporary folder, `npm ci` and `npm test` in
  `code/shem-console` pass, including the canon-copy check and `shem dev` with
  `shem console --web`, with no path reaching outside `code/`.
