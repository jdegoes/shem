---
id: 521
title: "Console web: the shared toggle style reads selected as disabled, and Timers shows DUE as raw ISO"
state: closed
kind: bug
area: [console-web]
assignee: console-toggle-521
created: 2027-01-01
updated: 2027-01-01
decisions: [1261, 1293]
resolution: fixed
closed_by: null
---

## Problem

The coordinator found these driving 207 on main ecc5ed55c, at
1280×800 and 760×900:

1. On Modes, the selected "Chart" toggle has pale text inside an
   orange ring. It reads as disabled beside "Path as list". This is
   ticket 458 item 7 again: 458 fixed the Sequence toggle locally, not
   the shared toggle style.
2. Timers shows DUE as raw ISO, "2099-01-01T00:00:00.000Z", while every
   other time in the detail is formatted (a time such as 16:29:56.957,
   or a date).
3. The second timer row's "no Cancel" reads oddly.

## Expected

1. Every selected toggle reads as selected (filled, or dark text),
   from the shared style, not per toggle.
2. DUE uses the detail's time formatter, with the full timestamp in
   its title.
3. The cell reads "can't cancel", with the reason in its title.

## Done when

- `layout-checks.ts` checks the selected-toggle contrast on every
  toggle a walk finds, not only Sequence's. It fails first on Modes on
  main.
- A walk checks that no cell in Timers shows a raw ISO timestamp, and
  that the Sleep row reads "can't cancel". Both fail first on main.
- The web tier, unit and parity pass through the runner, plus Firefox
  and WebKit for the changed walks.

## Log

- 2027-01-01: filed by the console lead from the coordinator's drive
  of 207 on main ecc5ed55c. Item 4 of that drive (the Interrupt
  dialog's focus) went to ticket 517.
- 2027-01-01: taken on branch `console-toggle-521`. One shared rule
  draws every selected toggle, and Modes' toggle became a `.btn`.
  `layoutOf` returns `toggles` (`toggleFitOf` over every toggle, at
  least as legible as its unselected sibling and at least 4.5:1). A
  planted pale toggle in actor-tabs.walk must be caught. DUE goes
  through `whenOf`, with the full timestamp as its title, and
  `Timer.Sleep` reads "can't cancel" (decision 1293).
- 2027-01-01: fail-first. The changed tests alone, with no code, on
  origin/main 87e492492 in a separate worktree, through the runner:
  - `--changed origin/main`, exit 1, stopped at unit: the DUE case
    got `'2099-01-01T00:00:00.000Z'` where `'2099-01-01 00:00'` was
    expected.
  - `--changed origin/main --tiers web`, exit 1: actor-tabs.walk, at
    1280 and at 760, gathered every failure. The selected "Chart"
    toggle had contrast 1.99 against 18.26, under 4.5, and so did
    "Path as list". DUE showed raw ISO, 0 of 2 DUE cells had the
    title, and the Sleep read "no Cancel". The planted pale toggle is
    caught.
- 2027-01-01: on the fix (3dc3fca1d, base 87e492492),
  `--changed origin/main`, exit 0: unit 634, integration 165/11/31,
  web 131/1/4 (the walks that ignore `toggles` pass too), tui, and
  parity 30/1. Then `--properties --changed origin/main`, exit 0:
  unit (full budgets), web timing, Firefox and WebKit (131/1/4
  each), tui timing, integration (full) 175/1/31, golem actor detail
  and web on Cluster.
- 2027-01-01: rebased onto a1cfbc215 and after (with 520). The rebase
  conflicted only in DECISIONS.md, and both sides were kept. 520
  changes copy.ts, which this ticket changes too, so the plain tiers
  ran again with `--changed origin/main` on the rebased tree (base
  5aac9cf7c), exit 0: unit 638, integration 167/11/31, web 132/1/4,
  tui, and parity 30/1. Both sides passed properties, so those stand
  (decision 1203).
- 2027-01-02: rebased onto 316b49653, after 550. 550 changed the same
  files (actor-tabs.ts, copy.ts, the view, style.ts and
  actor-tabs.walk.ts). Only DECISIONS.md conflicted, and both sides
  were kept. `--changed origin/main` on the rebased tree, exit 0:
  unit 644, integration 167/11/30, web 132/1/4, tui, and parity 30/1.
  Both sides passed properties, so those stand (decision 1203).
  Closed.
- 2027-01-02: rebased onto 9344d5705. Ticket 328 took decision 1291
  on main (ae2f31123), inside this block, so 521's is renumbered 1293,
  and the block's row in BLOCKS names 328 too. Then rebased onto
  cf549f256, where the lead fixed the row on main. The row now names
  [551, 328, 521]. `--changed origin/main --tiers unit`, exit 0:
  unit 644. The other changes since are tickets and docs, so the
  plain runs above stand (decision 1203). Closed.
