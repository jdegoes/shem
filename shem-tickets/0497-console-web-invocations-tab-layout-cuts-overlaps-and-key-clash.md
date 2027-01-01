---
id: 497
title: "Console web: the Invocations tab's tables are cut to one letter, its cards overlap at 760, x has two owners, and the sequence opens off screen"
state: closed
kind: bug
area: [console-web]
assignee: agent (branch console-invocations-layout)
created: 2027-01-01
updated: 2027-01-01
decisions: [1252, 1253]
resolution: fixed
closed_by: null
---

## Problem

The coordinator drove ticket 206's Invocations tab on main e2b78ad8f in
Chromium, over the shop seed. `check-landing` was ok and the flow works:
`x` says why, Enter opens the sequence, and a second Enter opens
History. But the layout fails, and 206's walk did not catch it.
The screenshots are in the scratchpad's `v206-keep/` (`1-tab`, `2-x`,
`3-seq`, `5-narrow`).

1. **Tables cut to one letter.** At 1280×800 with the actor list open,
   every header and cell of the Serving table is cut to one letter:
   "H… M… C… O…", "h… p… e… 1…". The Interrupt button is clipped to
   "Inte", and the Receipts table's headers are cut the same way.
   Ticket 439's header-or-cell fit evidently does not reach these
   nested tables, or the two-card grid gives them too little width.
2. **Cards overlap at 760 px.** Serving's row Interrupt button is drawn
   over the Calls held card, and the Serving card runs under the
   Receipts card. Receipts' handle column overflows its card.
3. **`x` has two owners.** The actor header shows "Cancel x", enabled,
   while the tab's footer binds `x` to "interrupt off". In the tab, `x`
   gives the interrupt message, so the header's `x` is dead there but
   still offered. That breaks the key-hint law (ticket 475, decision
   1230).
4. **The sequence opens below the fold.** After Enter, the sequence
   opens below the visible area and is not scrolled into view. The
   footer changes to "enter open turn", but nothing visible changes.

## Expected

- The tab's tables fit as 439's do. Each column is as wide as its
  header or its cells. A column that cannot fit is dropped and named in
  the hidden-columns note. A button is never clipped.
- The cards stack or reflow at narrow widths, so no card's box overlaps
  another's and no content overflows its card.
- One owner per key on a screen. Where the tab binds `x`, the header
  does not offer it, or the header's action is the one `x` runs.
- Opening a sequence scrolls it into view, and the focus moves to its
  first step.

## Done when

- **System** (`test/system/web/invocations-layout.walk.ts`, or added to
  206's walk), at 1280×800 with the actor list open and at 760×900:
  - no cut header or cell in the tab's tables (`scrollWidth <=
    clientWidth`, and each header's text measured against its box, as
    439's walk does);
  - no two card boxes overlap, and no child overflows its card;
  - every key shown on screen (header, footer, buttons) has one owner;
  - after Enter, the opened sequence's first step is in the viewport.
- The walk fails first against e2b78ad8f on each of the four, and
  passes after the fix.
- Unit cases for any core rule the fix adds (the key-owner check, or
  the fit for nested tables).
- The tiers for `src/web` (decision 1126), and properties' Firefox and
  WebKit, since the fix is layout.
- Priority: before ticket 207, which adds more tabs to the same grid.

## Log

- 2027-01-01: filed by the console lead from the coordinator's drive of
  206 on main e2b78ad8f.
- 2027-01-01: fail-first. The new walk alone
  (`test/system/web/invocations-layout.walk.ts`, no fix) on 8db0ee80f,
  through the runner: `node test/run.mjs --changed origin/main`, exit 1,
  web 2 failed (2). It gathers every check before it asserts. Its lines:
  - cut: `at 1280: cut: th "HANDLE": scroll 69 > client 44; ...
    td "h-running": scroll 92 > client 44`, and `at 760, the sequence
    open: cut: td "c-0ff7ed8e-9b67-5c0c-a9f8-cee2cd38af64": scroll 309 >
    client 300`;
  - cards: `at 1280: runs outside its card: button "Interrupt x" runs
    outside its card (956.2..1050.5 in 753.0..1002.5)`, and `at 760:
    runs outside its card: table "HANDLEMETHODCALLEROPENED..." runs
    outside its card (209.0..688.1 in 196.0..464.0)` (the boxes
    themselves do not intersect; their content spills over the next
    card, as in the shots);
  - two owners: `at 1280: a key with two owners: x: cancel | interrupt;
    v: waterfall | times` (the sequence's Waterfall button also showed
    `v`, beside the footer's `v times`);
  - off screen: `at 1280: the sequence off screen: its first step at
    998..1034, the footer at 772` and `at 760: ... at 891..927, the
    footer at 872`; `the first step not focused` at both.
- 2027-01-01: the fix (decisions 1252, 1253). The cards stack; each
  table is fitted to the tab as measured (`fitTable` over 441's
  `fitCard`, an identifier's cells wrapping at 24 cells, a column that
  cannot fit dropped and named); `TAB_OWNS` gives Invocations `x`, so
  the header's Cancel shows no key there; the Waterfall button drops
  its `v`; Enter scrolls the step at the cursor to the centre and
  focuses it. The walk's checks are in `layout-checks.ts` for 207's
  tabs to reuse. Unit: `fitTable`'s fit, drop, note and laws, and the
  key-owner law (`invocations.test.ts`, `actor-detail.test.ts`).
- 2027-01-01: checks. After the fix, on main 9f6443a96:
  `node test/run.mjs --changed origin/main` exited 0 (unit,
  integration, web, tui, parity). Its Firefox and WebKit properties, the
  new walk (`SHEM_CONSOLE_CHANGED` naming it, `--properties --changed
  origin/main`), exited 0: 2 passed on each. Ticket 461 then landed and
  shared `src/web/views.ts`, so after rebasing onto d9e2ca95c
  `--changed origin/main` ran again on the merged tree and exited 0:
  unit 270 passed; integration 128 passed, 5 skipped, 21 todo; web 119
  passed, 1 skipped, 4 todo; tui and parity (29 passed, 1 skipped).
  Ticket 438 then landed (e454b387e: the parallel tiers and the
  `shem-dev.ts` fixture the walk starts), so after rebasing onto
  c7dfa71dd `--changed origin/main` ran once more and exited 0: unit
  270 passed; integration 128 passed, 5 skipped, 21 todo; web 119
  passed, 1 skipped, 4 todo; tui and parity (29 passed, 1 skipped).
  The properties stand. Closed.
- 2027-01-01: CI, added by the console lead (decision 1203): the first
  green console run after this landing is run 53188815595 on Shem
  84fd0a3 (main c4a0a0436, which has this landing), with all 8 jobs
  green, Intel properties included. It was held while the two red Intel
  Firefox runs (7c2c76a, 938d2ec) were looked into. Those reds came on
  code that this run later passed, so they are intermittent and tracked
  in ticket 549, not caused by this landing.
