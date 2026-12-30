---
id: 277
title: "Console core: the checks engine (C21)"
state: open
kind: feature
area: [console, console-tui]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [509, 512, 784, 818, 915, 916]
resolution: null
closed_by: null
---

## Problem

C21's rules (a query, a severity, bounds), their counts and matches, forks left
out (`forked:yes`), evaluated within C11's budgets, are logic both hosts and the
check export need. The fixture's `attempt:unanswered` check (`web-196`) is not
among C21's rules: reconcile the two first.

## Expected

- The engine in core with its rule definitions shared through the project file.

## Plan

- Part of #187 (the umbrella).
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue), #199 (the query language), #275 (live data, refresh after
  writes, and polling budgets), #270 and #331 (the story it is tested over).
- After #189; step 6 of the map's "Order to build" (C21, diagnosis).
- Gains with (works without, and adds what each brings when it lands): #250
  (actor status, with the code revision), #240 (a turn journal on `shem dev`).
- Map items: C21 (`research/console-functionality.md`).
- Guide sections: "7 Checks (C21, C22)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

All in `code/shem-console`, run by its `npm test`; file names proposed.
`Story.check` and `Story.explore` run a short budget under `npm test` and the
full one under `npm run properties`.

- **Unit** (`test/unit/checks-engine.test.ts`): each rule over the sample
  shop's story (counts, matches, severity, bounds, forks left out with
  `forked:yes`); `Story.check` over generated actor populations that the
  engine's count equals the query's; the fixture's `attempt:unanswered`
  reconciled with C21's rules first.
- **Integration** (`test/integration/checks-engine.test.ts`, against #331's
  throwaway `shem dev` SQLite app): on the seeded shop the counts match the
  story and evaluation stays within C11's budgets. Rules that read status (S9)
  or the journal count from what today's routes give, and their gained counts
  are named `describe` blocks that land with #250 and #240.
- **System**, on #330's harness (`test/harness/`, a bare view over the engine's
  Logic), not on a screen ticket's files: `test/system/web/core-checks.walk.ts`
  and `test/system/tui/core-checks.frames.ts`: the harness view shows each
  rule's count and matches, and a write made during the walk changes them. The
  Checks screens (#226, #370) own their own walks and frames.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
