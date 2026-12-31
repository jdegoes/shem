---
id: 458
title: "Console web: the detail title's copy icon, \"More\" and the list's sort note each wrap onto a line of their own"
state: open
kind: bug
area: [console-web]
assignee: null
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

The coordinator found these on main (6f66c4566), driving the default
app at 1440 and at 760 px wide:

1. The detail title: at 1440, beside the list, the key is cut with "…"
   and the copy icon ⧉ drops to its own line under the title.
2. "More" wraps alone onto a second row under the action buttons.
3. The list note: "sorted by last activity, newest or largest first"
   sits right-aligned on its own line under "N columns hidden…",
   detached from it, at both widths.

## Expected

1. The copy icon stays on the title's line. The key is the part that
   gives way, cut with "…".
2. "More" stays on the action buttons' row. Where the row cannot hold
   every button, the buttons that do not fit go into "More", and
   "More" never wraps by itself.
3. The sort note reads with the hidden-columns count: on one line with
   it, or left-aligned under it.

## Done when

- A web walk at 1440 and at 760 checks each of the three by layout:
  - the icon's box shares the title's line;
  - "More" shares the buttons' row;
  - the note is on the count's line or starts at its left edge.
- Each check fails first, on main, before the fix.
- The web tier, unit and parity pass (decision 1126: src/web).

## Log

- 2026-12-31: filed by the console lead from the coordinator's drive
  of 208 on main.
