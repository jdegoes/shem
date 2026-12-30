---
id: 335
title: "Console tests: CI through npm test and npm run properties"
state: open
kind: test
area: [console, console-web, console-tui, tests]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [915, 916]
resolution: null
closed_by: null
---

## Problem

Every `code/` package runs by `npm test` and `npm run properties`, and its tests
start their own throwaway servers. The console package adds vitest projects,
Playwright's browsers and Bun to that (decision 916), and its tiers have to run
in the repository's CI (`code/.github/workflows/`) as well as on a developer's
machine.

## Expected

- `npm test` in `code/shem-console` runs, in order: the unit tier (#330), the
  integration tier (#331), the web system tier (#332), the TUI system tier on
  Bun (#333, by `test/system/tui/run.mjs`), parity (#334) and the acceptance
  tests that are ready (#269, #380); a tier that fails stops the run with its
  name. `npm run properties` runs the full `Story.check` and `Story.explore`
  budgets, the timing budgets (medians), Firefox and WebKit, and the other
  providers' suites, each on its own throwaway server.
- The suite takes the machine's test lock as Shem's suites do
  (`code/shem/test/lock.mjs`), and stops only the processes it started (its
  own PIDs and their descendants).
- A workflow in `code/.github/workflows/console.yml` installs Node, Bun 1.3.14
  or later and Playwright's browsers (`npx playwright install`) and runs both
  scripts, on a matrix of `macos-14` (arm64), `macos-13` (x64), `ubuntu-24.04`
  (x64) and `ubuntu-24.04-arm` (arm64), #379's platforms; `code/test-all.mjs`
  includes the package.
- `code/README.md` lists the package and how to run its tests.

## Plan

- After #189 and #330 to #334; step 1 of the map's "Order to build".
- Folds in the CI part of #268 ("run in CI").
- Part of #187 (the umbrella).

## Done when

- **Unit** (`test/unit/test-scripts.test.ts`): the package's `test` and
  `properties` scripts list the tiers in the order above, and `run.mjs` lists
  every `*.frames.ts` file under `test/system/tui/`.
- **Integration** (`test/integration/test-run.test.ts`): a run with a planted
  failure in each tier in turn stops at that tier and names it; a run holds the
  test lock, and a second run waits for it; after a run killed mid-tier, no
  process it started is left (its PIDs and descendants checked).
- **System:** the workflow runs green on a clean checkout of jdegoes/shem
  (synced by `scripts/push-shem.sh`) on every runner of its matrix, and red
  with a planted failure; `code/test-all.mjs` runs the console package's `npm
  test`.
