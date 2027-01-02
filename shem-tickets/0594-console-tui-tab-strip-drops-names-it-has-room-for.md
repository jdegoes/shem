---
id: 594
title: "Console TUI: the tab strip drops names it has room for"
state: open
kind: bug
area: [console, tui]
assignee: unassigned
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 528 (main 889ac6a2a, decision 1269) made the terminal's tab strip
never cut a word. The coordinator's check of its snapshot found a
usability regression. At 80×24 the strip went from
`[1 Sta] 2 His  3 Mod …` to `[1 State] 2  3  4  5  6  7  8  9`, with
about 45 columns left empty on that row. The 140-column split is the
same. Eight of nine tabs lost their names, and the space sits unused.

`tabStrip` (`src/tui/layout.ts`) has three forms, widest first: every
whole label, then the selected tab whole with the others as digits,
then digits only. Nothing lies between the first and the second.
Each unselected tab is also padded as ` label ` on top of the gap
between tabs, which costs 2 columns a tab.

## Expected

A greedy form between the first two:

- The selected tab is whole, in brackets: `[1 State]`.
- The other tabs get whole labels, with their counts, in a fixed order
  for the selected tab (nearest first, then rightward on a tie), while
  they fit. The rest are digits.
- Tabs are separated by single spaces, with no padding around an
  unselected label.

At 78 usable columns, with State selected, that is
`[1 State] 2 History 3 Modes 4 Invocations 5 Timers 6 Outbox 7 Graph
8 Agent 9` (one line, 77 columns): all but one label.

Because the order is fixed for a selected tab, the labels shown at a
width are a prefix of that order. So the count of whole labels can't
fall as the width grows.

## Done when

- Fail-first, on main:
  - the 80×24 detail snapshot (`detail.frames.ts`) shows at least 7
    whole labels;
  - a law over every width from digits-only to whole, for each tab
    selected and with and without counts: the number of whole labels
    never decreases as the width grows, no label is cut, the selected
    tab is always whole while it fits, and the strip fits the width.
  The snapshot case fails on main.
- 528's law (no label cut mid-word) still passes.
- The TUI guide's example in `code/shem/src/shem/README.md` and the
  website's console guide show the new form.
- Unit, tui and parity pass through the runner (`--changed
  origin/main`), plus `--tiers unit` (decision 1208). Then
  `--properties --changed origin/main`.

## Log

- 2027-01-02: filed by the console lead from the coordinator's check of
  ticket 528's snapshot. The 77-column example is the coordinator's
  count. The fixed order per selected tab is the lead's addition, so
  that the law holds by construction. Planned for 528's agent after
  585.
