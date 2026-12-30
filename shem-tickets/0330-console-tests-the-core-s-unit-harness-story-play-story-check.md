---
id: 330
title: "Console tests: the core's unit harness (Story, Play, Story.check)"
state: closed
kind: test
area: [console, tests]
assignee: console-infra
created: 2026-12-30
updated: 2026-12-30
decisions: [784, 915, 916, 925]
resolution: fixed
closed_by: null
---

## Problem

Decision 915 asks every UI ticket for unit tests on the host-free core: Effect
UI Story and Play tests and `Story.check` property tests over the core's Logic,
plus pure functions. Effect UI ships `effect/ui/testing` with `TestHost`, Play,
Story and Scene tests, `Story.check` (properties generated from Schemas) and
`Story.explore` (searches Message and Command orderings), and the terminal host
adds the FFI-free `OpenTuiPlay` and `TestOpenTuiEvents`
(`research/console-ui-effect-ui.md`, "Testing"). `Story.check` draws Messages
at random from Schemas and samples Command and query results by seed, so on its
own it gives no coverage of every class. The package has no harness around
these yet: no shared generators for the domain, no fake `ShemClient`, no rule
that keeps a test host-free, and nowhere for a core ticket to run a system test
before the screens that use it exist (decision 916).

## Expected

- `test/unit/` in `code/shem-console`, run by `npm test` on Node under
  `@effect/vitest` (decision 916; no DOM, no FFI):
  - a harness module, `test/unit/harness.ts`, that mounts a core Logic under
    `TestHost` with a `ShemClient` test Layer fed from in-memory pages and
    streams, so a test states its world in data;
  - Schema-driven generators for the domain (actor refs, statuses, turns,
    events, query ASTs, the dialogs table's models), each enumerating every
    equivalence class to a bounded depth and breadth, with a coverage check that
    fails when a class is never produced, not random-uniform;
  - the generators plug into `Story.check` and `Story.explore` through their
    `messages` option, and the test Layer draws each Command's and query's
    outcome (success, each typed failure, interruption, a slow answer) from an
    enumerated outcome generator with the same coverage check;
  - a short budget under `npm test` and the full one under `npm run
    properties`;
  - `test/unit/tui/` for `OpenTuiPlay` tests of the terminal's views, FFI-free
    so they run on Node; `OpenTuiPlay` has no layout, so columns and fit are
    asserted on the pure layout model `src/tui/layout.ts`, or in the system
    tier.
- **The core harness app** (`test/harness/`): one bare view per host (an
  `effect/ui/html` page, an OpenTUI screen) that mounts any core Logic by name
  over #331's fixture, so a core ticket (#190, #199, #266, #275, #276, #277)
  has its own system test (`test/system/web/core-<topic>.walk.ts`,
  `test/system/tui/core-<topic>.frames.ts`) before any screen uses it (decision
  916). Built only into the test build.
- The mock's `lint-literals.mjs` ported as a unit test it owns,
  `test/unit/literals.test.ts`: no user-visible copy or data written in a host
  (`src/web/`, `src/tui/`); everything comes from the core's copy catalogue
  (decisions 746, 750). Other tickets extend it with a named `describe` block.

## Plan

- After #189, whose first slice writes the first Story and Play tests; this
  ticket turns them into the shared harness. Step 1 of the map's "Order to
  build", with #331 to #335. It grows with #190 (the domain Schemas the
  generators are drawn from): each Schema #190 adds gets its generator here, in
  the same commit.
- Every UI ticket's unit tier uses it; every core ticket's system tier uses
  `test/harness/`.
- Folds in the unit part of #268 (porting `lint-literals.mjs` and the "one
  actor, one truth" counts of `invariants.mjs` that are pure, copied into
  `test/fixture/canon/`).
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/lint-literals.mjs`,
  `console/mocks/invariants.mjs`.

## Done when

- **Unit:** `test/unit/harness.test.ts` (a Logic mounted with a world in data
  renders it, a Message updates it, a Command reaches the test Layer);
  `test/unit/generators.test.ts` (each generator's coverage check passes, and
  fails on a generator that drops a class, a mutant kept in the file; the
  outcome generator reaches every outcome class through `Story.check`);
  `test/unit/literals.test.ts` (the ported lint passes on the package and fails
  on a planted literal in each host); `test/unit/tui/harness.play.ts`
  (`OpenTuiPlay` drives a view by keys on Node);
  `test/unit/tui/layout-base.test.ts` (the model's primitives: a width budget,
  truncation by display width with wide glyphs, dropping parts from the left;
  #339 owns the frame's rules in `test/unit/tui/layout.test.ts`).
- **Integration** (`test/integration/harness.test.ts`): the harness app mounts
  a core Logic over #331's real fixture and the real Shem client.
- **System:** `test/system/web/harness.walk.ts` and
  `test/system/tui/harness.frames.ts` open a core Logic by name in each bare
  view, keyboard only.
- All under `npm test`; the full `Story.check` and `Story.explore` runs under
  `npm run properties`.

## Log

- 2026-12-30: built (decision 925). Unit: `test/unit/harness.test.ts`,
  `test/unit/generators.test.ts` (each generator's classes and a mutant of
  each; the outcome generator's eight classes through `Story.check`),
  `test/unit/explore.test.ts` (`Story.explore` over the list and the
  tail), `test/unit/literals.test.ts`, `test/unit/tui/harness.play.ts`
  and `test/unit/tui/layout-base.test.ts`. Integration:
  `test/integration/harness.test.ts`. System:
  `test/system/web/harness.walk.ts` and
  `test/system/tui/harness.frames.ts`. `Story.explore` found a page
  naming an actor twice shown twice; the list now keeps it once. The
  generators for query ASTs and the dialogs' models come with the tickets
  that add those Schemas. The Plan's fold-in of the pure counts of
  `invariants.mjs` waits for #270's canon copy, which owns
  `test/fixture/canon/`.
