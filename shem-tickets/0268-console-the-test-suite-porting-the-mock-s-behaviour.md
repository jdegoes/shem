---
id: 268
title: "Console: the test suite, each mock check's real counterpart"
state: open
kind: test
area: [console, console-web, tests, console-tui]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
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

- Each of the mock's behaviour checks has one real counterpart, owned by a
  test-infrastructure ticket, so nothing is ported twice:
  - `lint-literals.mjs` (no copy or data in a host) and the pure laws of
    `invariants.mjs` ("one actor, one truth" counts): #330,
    `test/unit/literals.test.ts` and the core's unit tests;
  - `commands.mjs` (every printed command runs): #331,
    `test/integration/commands.test.ts`, which #331 owns and #267 extends with a
    named `describe` block;
  - `web/walk.mjs` (every flow keyboard-only, every screen reached): #332,
    `test/system/web/`;
  - `tui/flow-keys.mjs` and `tui/fit.mjs` (the terminal flows' keys, every frame
    fits): #333, `test/system/tui/`;
  - `parity.mjs` (web and TUI show the same facts): #334,
    `test/system/parity.test.ts`;
  - `invariants.mjs`'s laws over the story: #270's seeding, asserted after
    seeding by #331;
  - running them in CI: #335.
- `guide.mjs`, `usecases.mjs` and `decisions.mjs` hold the canon's documents to
  the mock and stay with the canon.

## Plan

- Part of #187 (the umbrella).
- After #189 (the package on Effect UI and the first slice on both hosts); the
  counterparts land in #330 to #335.
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue), #195 (the frame), #270 (the sample shop application and its
  incident, for tests and docs).
- Guide sections: "Flows" (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Each counterpart above has landed in `code/shem-console` and runs under its
  `npm test` (#330 to #334) and in CI (#335).
- Each counterpart fails on a planted fault of the kind its mock check caught
  (a host literal, a command that does not run, a dead control, a frame past
  its width, a fact drawn differently on one host).
