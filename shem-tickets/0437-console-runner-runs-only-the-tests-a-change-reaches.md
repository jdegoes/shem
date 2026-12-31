---
id: 437
title: "Console runner: run only the tests a change reaches (--changed <base>)"
state: closed
kind: test
area: [console, tests]
assignee: console-run-changed
created: 2026-12-31
updated: 2026-12-31
decisions: [1126, 1160, 1161]
resolution: fixed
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
- 2026-12-31: built on the console-run-changed branch from main
  a8ab3cf0e, with main 57df96145 (decision 1128's block) merged.
  - `test/changed.mjs`: the rules as a pure function from the changed
    paths to the tiers (`choose`), with what it says (`describeChoice`)
    and what to ask vitest (`relatedInputs`).
  - `test/related.mjs`: vitest's own `related`, through its Node API,
    because `vitest list` takes no `--related`.
  - `test/run.mjs --changed <base>` for both scripts. The change is
    `git diff --name-only <base>` and the untracked files, or, planted,
    `$SHEM_CONSOLE_CHANGED`. It prints the choice before it runs
    anything. With no tier chosen it says "no tier to run" and exits 0,
    without the build.
  - `test/tiers.mjs`: each properties tier names the plain tier it
    `extends`, and its own `filter`.
  - Without `--changed`, everything runs as before, and CI is
    unchanged.
- 2026-12-31: two findings, both logged as provisional decisions the
  lead accepted.
  - vitest's graph alone misses the walks that spawn the real console.
    For `src/core/actor-list.ts` it gives 6 web walks and leaves out
    `shop.walk.ts` and `actors-counts-shop.walk.ts`. So a `src/core` or
    `src/web` change also asks about `test/fixture/console.ts`, which
    selects 18 (decision 1160). A change to `code/shem` or the provider
    packages the tiers drive runs everything; their docs run nothing.
  - Parity runs on any `src/` change: the superset of this ticket's
    rule and decision 1126's rows. The golem actor detail tier runs
    where vitest relates its test (decision 1161).
- 2026-12-31: tests.
  - `test/unit/changed.test.ts`: each rule as a law over `choose`,
    with two planted twins that the laws name. A `src/core` change
    mapped to the web tier alone fails "a src/core change runs unit,
    integration, web, tui and parity". A runner change that skips
    acceptance fails "a change to test/run.mjs runs every tier,
    whole". There is also the 433 case on the real graph, and checks
    on what it says.
  - `test/integration/test-run.test.ts`: on a planted `src/tui` change
    it runs tui and skips web; on a docs-only change it runs no tier,
    says so, and exits 0.
  - Before the fix there was no `--changed`, so these tests were new
    and failed on its absence. Each one passed once the rules were in.
- 2026-12-31: closed. The change is to the runner, so under decision
  1126 the final run is everything. On ee36ed8bc the full `npm test`
  exited 0 with every tier passed. The full `npm run properties` exited
  0 with every tier passed (unit full budgets, web timing, Firefox 942
  s, WebKit 788 s, tui timing, integration full 300 s, golem actor
  detail, and web on Cluster through its own throwaway server).
  `markdownlint .` exited 0. Squashed onto main 57df96145.
