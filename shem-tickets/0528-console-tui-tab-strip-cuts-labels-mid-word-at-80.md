---
id: 528
title: "Console TUI: at 80 columns the actor detail's tab strip cuts its labels mid-word"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: [1276]
resolution: null
closed_by: null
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
