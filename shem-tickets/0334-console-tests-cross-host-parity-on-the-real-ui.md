---
id: 334
title: "Console tests: cross-host parity on the real UI"
state: closed
kind: test
area: [console, console-web, console-tui, tests]
assignee: console-infra
created: 2026-12-30
updated: 2026-12-30
decisions: [746, 750, 784, 915, 916, 929, 930, 931]
resolution: fixed
closed_by: null
---

## Problem

The mock's `console/mocks/parity.mjs` compares each web screen with the TUI
frame that shows the same scenario: the connection, job ids, versions, turn
numbers and tallies, the job chip, the Jobs badge, a dialog's rows and each
action's command. With one core (decision 915) the real hosts must agree the
same way, or a host has grown its own copy or logic.

## Expected

- `test/system/parity.test.ts` in `code/shem-console`: for each scenario, the
  same fixture state is opened in the real web UI (Playwright, as #332) and the
  real TUI (frames on Bun, as #333), and the facts each shows are extracted and
  compared; a fact on one host and not the other fails unless the guide marks it
  host-only.
- The scenario list grows with the screens: each UI ticket that has both hosts
  adds its scenarios.

## Plan

- After #332 and #333; needs #331 (the fixture). Step 1 of the map's "Order to
  build": it starts with #189's first slice and #330's harness views on both
  hosts, and each later ticket with both hosts adds its scenarios here, in a
  named `describe` block.
- Folds in the parity part of #268 (the mock's `parity.mjs`).
- Part of #187 (the umbrella).
- Guide sections: "Conventions"; "Status and glyphs (both hosts, C41)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/parity.mjs`.

## Done when

- `test/system/parity.test.ts` passes on every scenario the shipped screens
  have, and fails on a planted mismatch (a tally drawn differently on one
  host).
- Under `npm test` in `code/shem-console`.

## Log

- 2026-12-30: built (decision 929). `test/system/parity.test.ts`, its own
  vitest project `parity`, runs under `npm test` after the TUI tier. Its
  terminal side is `test/system/parity-tui.ts`, run on Bun. It passes on
  the first slice's list, State tab and tail, and on the harness's
  `ActorList` and `EventTail`. It fails on a planted mismatch: the web
  draws the list's tally as 6.
- 2026-12-30: each row's facts are now tied to its actor key (decision
  930). Before, turns and statuses were compared as per-screen sets, so
  two rows that swapped their turns or their statuses passed, as in the
  mocks' round 36. Parity now compares the rows key by key:
  `facts.ts`'s `rows` on the terminal side, the shown table's cells on
  the web side. Two more planted cases each fail the rows and pass the
  flat sets: two list rows' turns swapped, and two tail rows' ends
  swapped (on the shop fixture). `frame-facts.test.ts` reads the rows
  from a recorded frame.
- 2026-12-30: a key the terminal cuts with `…` binds to one actor only
  (decision 931). `matchKey` binds it when it prefixes exactly one row
  key and is long enough to tell that key from every other key on the
  screen; otherwise parity fails, naming the keys. The list's KEY column
  is at most 40 wide at every width, so no width clears a longer shared
  prefix. The planted pairs are therefore checked at 80 and at 140
  columns:
  - keys sharing their first 20 characters pass;
  - keys sharing their first 53 fail as ambiguous, both named.

  `frame-facts.test.ts` tests `matchKey`: unique, ambiguous, too short
  and none.
