---
id: 585
title: "Console runner: --changed misses the unit tests that read src/ as text"
state: open
kind: bug
area: [console, test]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: []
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

A change under `src/` runs every test that reads `src/` as text, the
same way `SPAWN_REACH` adds the spawners. The list of those tests is
found from the tests themselves, for example every test file that
reads a path under `src`, not kept by hand, so a new source-scanning
test is covered without an edit.

## Done when

- Fail-first, on main: a `test/unit/changed.test.ts` case plans
  `--changed` for a change to `src/core/screens.ts` alone and asserts
  that `copy.test.ts`, `literals.test.ts` and `package-boundary.test.ts`
  are in the unit tier's files. It fails on main.
- The runner adds them, with a `[run] changed:` line naming why.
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
