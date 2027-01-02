---
id: 585
title: "Console runner: --changed misses the unit tests that read src/ as text"
state: open
kind: bug
area: [console, test]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: [1208]
resolution: null
closed_by: null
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
