---
id: 332
title: "Console web tests: system walks of the real UI with Playwright"
state: closed
kind: test
area: [console-web, tests]
assignee: console-infra
created: 2026-12-30
updated: 2026-12-30
decisions: [784, 915, 916, 927]
resolution: fixed
closed_by: null
---

## Problem

The mock's `console/mocks/web/walk.mjs` walks the guide's flows keyboard-only in
the mock: every step a key press, and after each step no page error, no dead
control, no dialog parameter left in the URL, Esc and `-` add no history entry,
and no single-letter key writes. Decision 915's system tier asks the same of the
real web UI: a Playwright walk of the real `shem console --web` over a real
application.

## Expected

- `test/system/web/` in `code/shem-console`, run by vitest under `npm test`
  (decision 916), with Playwright's library and `@axe-core/playwright` as dev
  dependencies: a walk helper (`test/system/web/walk.ts`) that starts #331's
  fixture, starts `shem console --web` against it, opens the printed URL in
  Chromium, and drives it by keys with the mock walk's per-step assertions and
  an axe check of each page reached (no serious or critical violation).
- One walk file per UI ticket (`<topic>.walk.ts`), named in that ticket's Done
  when and owned by it (decision 916); every screen reached by a key from
  another screen, as the mock walk's reach flow checks.
- Chromium under `npm test`; Firefox and WebKit under `npm run properties`,
  their browsers installed by `npx playwright install` in CI (#335).
- Visual tests against the design pass's baselines (#188), kept apart from the
  behaviour walks.

## Plan

- After #189 (the first walk, `first-slice.walk.ts`). Step 1 of the map's
  "Order to build"; it needs #331 (the fixture). The reach walk grows with the
  router: it covers whatever screens exist when it runs, starting with #189's
  and #330's harness view, and needs no later screen ticket.
- #191 (the backend) extends the helper's start-up when it replaces #189's
  first server.
- Folds in the web part of #268 (the mock's `walk.mjs` and its reach flow).
- Part of #187 (the umbrella).
- Guide sections: "Flows"; "Focus and Esc"; "Keys"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/walk.mjs`.

## Done when

- **Unit** (`test/unit/walk-assertions.test.ts`): the per-step assertions (dead
  control, a dialog parameter left in the URL, a history entry added by Esc)
  judge recorded page states correctly.
- **Integration** (`test/integration/walk-start.test.ts`): the helper starts
  the fixture and the backend, reads the printed URL, and stops both, pass or
  fail.
- **System:** `test/system/web/walk.walk.ts` proves the helper: a planted dead
  control, a page error, an axe violation and a key that writes on its own each
  fail the walk; `test/system/web/reach.walk.ts`: every screen the router knows
  is reached by a key.
- All under `npm test` in `code/shem-console`, headless; Firefox and WebKit
  under `npm run properties`.

## Log

- 2026-12-30: built (decision 927). Unit:
  `test/unit/walk-assertions.test.ts`, which judges recorded states
  through `test/system/web/walk-judge.ts`. Integration:
  `test/integration/walk-start.test.ts`. System:
  - `test/system/web/walk.walk.ts`: a clean walk passes; a planted dead
    control, a page error, an axe violation and a key that writes on its
    own each fail the walk.
  - `test/system/web/reach.walk.ts`: every `Screen` case reached by a
    key, and every Logic of the harness app reached from its picker.

  Every walk runs on Chromium under `npm test`, and on Firefox and WebKit
  under `npm run properties`. The Firefox run found two bugs in the real
  console, both fixed:
  - the detail's Events tab never got an answer (fixed with
    `cache: "no-store"`);
  - a stream resolved only at its first event (fixed with a leading blank
    line).

  The visual tests against #188's baselines are in Expected but not in
  Done when, so they are not built here; they stay with #188.
