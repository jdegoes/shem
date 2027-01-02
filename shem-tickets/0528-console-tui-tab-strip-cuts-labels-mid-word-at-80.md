---
id: 528
title: "Console TUI: at 80 columns the actor detail's tab strip cuts its labels mid-word"
state: closed
kind: feature
area: [console-tui]
assignee: console-tui-tab-labels-528
created: 2027-01-01
updated: 2027-01-01
decisions: [1276, 1269]
resolution: fixed
closed_by: console-tui-tab-labels-528
---

## Problem

Found in ticket 347, on its branch `console-tui-detail-347`. The
terminal's actor detail draws the guide's nine tabs in one strip
(`tabStrip` in `code/shem-console/src/tui/layout.ts`, decision 1276).
When the whole labels do not fit, it cuts every label to five letters,
then to three, then to bare digits. At 80 columns, the common terminal
default, the detail's strip reads:

```text
[1 Sta] 2 His  3 Mod  4 Inv  5 Tim  6 Out  7 Gra  8 Age  9 Eve
```

This comes from `--changed origin/main` on 347's branch (de36520c4 plus
347), in `test/system/tui/first-slice.frames.ts` at 80×24. The selected
tab, State, is cut too. That test now pins the cut form: it looks for
`[1 Sta` in place of `1 State`. So the truncation is asserted as if it
were designed.

## Expected

At 80 columns every label in the strip is a whole word or a designed
short form, never a word cut mid-way. For example, the selected tab
keeps its full name and the others show as their digits, or each tab
has a short name chosen for it in the core's copy (`copy.tabs`). Either
way, the selected tab's name can be read in full.

## Plan

- Choose the form, with its reason, as a decision. Candidates: the
  selected tab whole and the rest as digits; or short names per tab in
  `copy.tabs`, which the web's narrow frame could share.
- Change `tabStrip`'s fallbacks so that no step cuts a word mid-way.
  Keep its laws (`test/unit/tui/detail-layout.test.ts`): the strip fits
  wherever its digits alone do, and a wider strip never has shorter
  labels.
- Update the guide's terminal paragraph, the website's `cli.md` and
  the Actor entries in `test/system/tui/__snapshots__/fit.frames.ts.snap`.
- Rank: after ticket 347 lands (it owns `tabStrip`), beside 348 to 351.

## Done when

- No tab label in the strip at 80 columns is cut mid-word. A law in
  `detail-layout.test.ts` checks every width from the digits-only width
  to the whole labels' width, for each tab selected in turn.
- `first-slice.frames.ts` asserts the designed form at 80×24, not
  `[1 Sta`. `detail.frames.ts` asserts it at 80×24 too.
- `npm test` in `code/shem-console` (`--changed origin/main`) passes,
  and the guide, the website and the decision log say which form was
  chosen.

## Log

- 2027-01-01: fail-first on main 79c4cbadf, through the runner, both
  steps of pid 51704.
  - Unit (`--changed origin/main --tiers unit`, exit 1): the new law in
    `detail-layout.test.ts` found 2601 words cut and 557 places where
    the shown tab was not whole, for instance `state at 63: "Sta" is
    State cut, in "[1 Sta] 2 His  3 Mod ..."`.
  - Tui (`--tiers tui`, exit 1): `detail.frames.ts` and
    `first-slice.frames.ts` both failed at 80×24, and at 140×40 beside
    the list, on `[1 Sta] 2 His  3 Mod  4 Inv ...`.
  - An earlier launch (pid 4604, exit 1) stopped at its first failing
    check, so the law now gathers every failure of both kinds.

  `evidence/ticket-528/fail-first.txt`.
- 2027-01-01: the fix (decision 1269). The strip's forms, widest
  first: whole labels two spaces apart, then one space; then the shown
  tab whole and the others their digits; then digits alone. The
  five- and three-letter cuts are gone. Tests:
  - `detail.play.ts` asserts each shown tab whole;
  - the five-letter assert in `detail-layout.test.ts` is gone;
  - `fit.frames.ts.snap`'s two Actor strips now read `[1 State] 2  3
    ...`, changed by hand with Edit, not by the runner.

  Docs: the guide's terminal paragraph and the website's `cli.md`
  frame, which drew `2 Histo  4 Invoc`.
- 2027-01-01: gate runs on main e71cf3fd2. Under decision 1208's
  interim rule, `--changed origin/main` is followed by the whole unit
  tier (`--tiers unit`).
  - Run 1 (pid 78124): `--changed` stopped at unit, exit 1, because
    `detail.play.ts` gave `Locator.text` a string, which matches only
    an element's whole text. It now gives an escaped pattern. Its
    queued unit step was stopped by its own PID tree.
  - `detail.play.ts` and `detail-layout.test.ts`, run directly: 10 of
    10 passed.
  - Run 2 (pid 78406) was stopped while it was queued, before it took
    the lock, when the console lead held the lock for console-gap-key.
  - Run 3, on main 9b5c743d6 after gap-key, rebuilt and reinstalled
    (pid 17438):
    - `--changed origin/main`, exit 0: unit, integration, tui (the
      frame tests at 80×24 and 140×40) and parity passed.
    - Then `--tiers unit`, the whole tier, exit 0.
  - The website's `npm test` passed.

  `evidence/ticket-528/{fail-first,changed.runner,unit.runner}.txt`.
  Closed.
