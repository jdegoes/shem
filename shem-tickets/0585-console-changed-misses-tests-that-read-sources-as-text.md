---
id: 585
title: "Console runner: --changed misses the unit tests that read src/ as text"
state: closed
kind: bug
area: [console, test]
assignee: console-changed-unit-585
created: 2027-01-02
updated: 2027-01-02
decisions: [1208]
resolution: fixed
closed_by: console-changed-unit-585
---

## Problem

Ticket 560 (main c006439c9) turned main's unit tier red:
`test/unit/copy.test.ts` failed with "web.frame.gapSaid: expected
[ 'src/core' ] to deeply equal [ 'src/web' ]". 560 had moved the gap
chip's title into `src/core/screens.ts`, so a web copy key was used by
the core. Ticket 574's agent found it on main, and its
`--changed origin/main` run stopped at unit.

560's own `--changed origin/main` run exited 0
(`code/shem-console/evidence/ticket-560/changed.runner.txt`). Its list
of 45 related unit files has no `copy.test.ts`. The runner relates a
unit file to a change by imports (`test/changed.mjs`,
`test/related.mjs`). Beside that, only the TUI's, parity's and the
web process's reaches are added by path. Some unit tests read the
package's sources as text with `readdirSync` and `readFileSync`, not
by import:

- `test/unit/copy.test.ts`: where each copy key is used;
- `test/unit/literals.test.ts`: literals in `src/web`, `src/tui` and
  `src/shared`;
- `test/unit/package-boundary.test.ts`: what each `src/` directory
  imports.

A change under `src/` can break any of them, and `--changed` doesn't
run them unless the change also happens to import-reach them.
`copy.test.ts` imports `src/core/copy.ts` and `src/core/connections.ts`
only, so a change to `screens.ts` never reaches it.

Whether other unit, integration or system files read sources as text
is for this ticket to find. Each one goes in the Log.

## Expected

Decision 1208 (provisional): a change under `src/` or `test/unit/`
runs the whole unit tier, about 8 s, instead of the unit files related
by imports. A test that reads files as text, today's or a future one,
then can't be missed, and nothing models which tests do. Import-based
selection stays for the integration, system, TUI and parity tiers,
where it saves minutes.

## Done when

- Fail-first, on main: a `test/unit/changed.test.ts` case plans
  `--changed` for a change to `src/core/screens.ts` alone and asserts
  that the unit tier runs whole (`files: null`). A second case does the
  same for a change to one `test/unit/` file. Both fail on main.
- The runner runs the whole unit tier for those changes, with a
  `[run] changed:` line saying why. The other tiers' selection is
  unchanged, and the existing `changed.test.ts` cases for them pass.
- The changed test and unit pass through the runner
  (`--changed origin/main`). Then `--properties --changed origin/main`.
- The console's README section on `--changed` says so.

## Log

- 2027-01-02: filed by the console lead. a2565 found main red at
  copy.test and fixed the key on its own branch
  (`console-gap-key`: `gapSaid` moves to `copy.connection`). This
  ticket is the gap that let 560 land red. The cause was read from
  560's runner output and the tests' code, not yet run. Planned
  for ticket 560's agent, after 528.
- 2027-01-02: the coordinator set the fix: run the whole unit tier on
  any `src/` or `test/unit/` change, not a model of which tests read
  sources as text (decision 1208). Expected and Done when are
  rewritten to that. The coordinator also runs the console's unit tier
  on each landed main from now on.
- 2027-01-02: fail-first on main dc2d55ffa, `--changed origin/main
  --tiers unit` (pid 96019, exit 1). Two new `changed.test.ts` cases
  each failed in both suites:
  - a change to `src/core/screens.ts` alone gave `expected [
    'test/unit/screens.test.ts' ] to equal null`;
  - a change to one `test/unit/` file gave the same, with that file.
  The run's own plan shows the gap: `runs unit: vitest relates 1 unit
  file (test/unit/changed.test.ts)`. `evidence/ticket-585/fail-first.txt`.
- 2027-01-02: which tests read the sources as text. These unit tests
  read `src/` as text:
  - `copy.test.ts`, `literals.test.ts` and `package-boundary.test.ts`;
  - `host-free.test.ts` (src/core's imports), `tui/theme.test.ts`
    (src/tui's colour names) and `deploys.test.ts` (code/shem's CLI
    source);
  - `changed.test.ts` (src's folders).

  The whole unit tier covers them all. The integration and system files
  that read files read runtime ones: ports files, a console home, the
  test lock, saved settings. None reads `src/`, so their import-based
  selection stands.
- 2027-01-02: the fix (decision 1208). `test/changed.mjs` gains
  `UNIT_WHOLE` (`src/`, `test/unit/`). A changed file under it runs the
  unit tier, and the properties suite's "unit (full budgets)", whole,
  with the line `[run] changed: runs unit: <file> is under src/ or
  test/unit/, which unit tests read as text: the whole unit tier
  (decision 1208)`. The other tiers keep vitest's related files.
  - The existing law "a narrowed tier's command names its files" used a
    `test/unit/` change. It now uses an integration file, since a unit
    change no longer narrows.
  - README.md's and code/README.md's `--changed` passages say so.
  - `changed.test.ts`, run directly: 16 of 16 passed.
- 2027-01-02: `--changed origin/main` on main aaea0ceab (pid 49003,
  exit 0). Since `test/changed.mjs` changed, it ran every tier: unit
  (77 files, 858 tests), integration, web, tui, parity and acceptance
  passed. The new `[run] changed:` line for a `src/` or `test/unit/`
  change is asserted by the two `changed.test.ts` cases (its why
  names the whole unit tier), which passed in that unit tier.
  `evidence/ticket-585/changed.runner.txt`.
- 2027-01-02: rebased onto main 8e46dd7ae. Its new changes are
  `code/shem` test scripts and tickets, which don't reach the console
  (decisions 1051 and 1206), so the gate stands. `--properties
  --changed origin/main` (pid 6253, exit 0) ran every properties tier,
  and all passed: unit (full budgets), web timing, web on Firefox and
  WebKit, tui timing, integration (full), golem actor detail and web
  on Cluster. `evidence/ticket-585/properties.runner.txt`. Closed.
