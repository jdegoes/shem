---
id: 437
title: "Console runner: run only the tests a change reaches (--changed <base>)"
state: open
kind: test
area: [console, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: [1126]
resolution: null
closed_by: null
---

## Problem

Every console change runs the whole `npm test` (about 14 minutes here:
web 400 s, integration 254 s, tui 73 s, parity 29 s, build 26 s) and
often the whole `npm run properties` (about 26 minutes: Firefox 614 s,
WebKit 543 s, integration (full) 261 s). This happens however little the
change reaches. A ticket for the TUI alone reran the web walks on three
browsers. A docs-only merge reran everything. A landing reran the full
suite on top of the branch's own full runs. On 2026-12-31 John found that
this took most of the build's time.

## Expected

`node test/run.mjs --changed <base>` (and
`npm test -- --changed <base>`) runs only what the change since
`<base>` can reach. The rule is
decision 1126's:

- The vitest projects take vitest's own `--changed <base>`, which picks
  the test files whose import graph reaches a changed file, plus the
  changed test files themselves.
- The TUI frames on Bun and parity run when a file under `src/tui/`,
  `src/core/` or their tests changed.
- Each properties tier runs only when the plain tier it extends would
  run. Firefox and WebKit, for example, run only when the web walks
  would.
- A change to the runner, the tiers, the vitest config, a package file
  or the build runs everything.
- A change to only docs, tickets, DECISIONS or evidence runs no tier. It
  says so.
- The runner prints which tiers and files it chose, and why.

## Plan

- `test/changed.mjs`: the path rules, a pure function from the changed
  files to the tiers, with unit tests over each rule and planted cases.
  Examples: a `src/tui` change that skips the web walks, and a
  `src/core` change that must run all tiers.
- `test/run.mjs` takes `--changed <base>` for both scripts. Without it,
  it runs everything, as today.
- CI keeps running everything on main.

## Done when

- **Unit** (`test/unit/changed.test.ts`): the rules above, each with a
  case, and two planted twins that fail: a `src/core` change mapped to
  the web tier alone, and a runner change that skips a tier.
- **Integration** (`test/integration/test-run.test.ts`): `--changed` on
  a planted change to a file that only the TUI reaches runs the tui tier
  and skips web. On a docs-only change it runs no tier and exits 0.
- The README and AGENTS guidance for the console say when to use it.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: filed by the console's lead after John's review of where
  the build's time goes (decision 1126).
