---
id: 268
title: "Console: the test suite, porting the mock's behaviour checks"
state: open
kind: test
area: [console, console-web, tests]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

The mock's checks split. `walk.mjs` (every flow keyboard-only, every screen
reached), `commands.mjs` (every printed command runs), `lint-literals.mjs` (no
copy or data in a host) and `parity.mjs` (web and TUI show the same facts) test
behaviour; `invariants.mjs` tests the fixture's model: its laws move to the
seeding script, and its "one actor, one truth" counts become UI tests.
`guide.mjs`, `usecases.mjs` and `decisions.mjs` hold the canon's documents to
the mock and stay with the canon.

## Expected

- `npm test` and `npm run properties` in the console package: walk, commands and
  lint over a throwaway server per provider (memory and SQLite always; Cluster,
  Cloudflare local and Golem in their suites); parity once the TUI exists;
  visual tests from the design's baselines.

## Plan

- Part of #187 (the umbrella).
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue), #195 (the frame), #270 (the sample shop application and its
  incident, for tests and docs).
- Guide sections: "Flows" (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Each behaviour check has its real counterpart, run in CI.
