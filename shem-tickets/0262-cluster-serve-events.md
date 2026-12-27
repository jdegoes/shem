---
id: 262
title: "Cluster: serve `events` (the console's live tail)"
state: open
kind: feature
area: [provider-cluster]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [391, 784]
resolution: null
closed_by: null
---

## Problem

Cluster's `events` answers 501, so the console's tail polls instead.

The map's "What each provider gives without new capabilities" marks it a gap
(decision 391 treats a provider difference as a bug).

## Expected

- The gap closed, or documented as inherent in the provider-differences doc.

## Plan

- Part of #187 (the umbrella).
- Guide sections: "States every screen handles"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- A test on the provider; the console's unsupported state for it removed or kept
  as inherent.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
