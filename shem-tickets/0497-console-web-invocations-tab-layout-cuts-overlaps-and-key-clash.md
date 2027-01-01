---
id: 497
title: "Console web: the Invocations tab's tables are cut to one letter, its cards overlap at 760, x has two owners, and the sequence opens off screen"
state: open
kind: bug
area: [console-web]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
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
