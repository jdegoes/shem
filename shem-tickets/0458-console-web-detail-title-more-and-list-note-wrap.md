---
id: 458
title: "Console web: the detail title's copy icon, \"More\" and the list's sort note each wrap onto a line of their own"
state: open
kind: bug
area: [console-web]
assignee: null
created: 2026-12-31
updated: 2027-01-01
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
4. The Invoke review frame's sections have no space between them.
   REASON's label touches the amber warning above it, and COMMAND's
   touches the "not sent" line.
5. The Reason field takes typing, but its caption says "not sent: Shem
   records no reason for this write". It invites input that goes
   nowhere.
6. The answer reads "create:91dbb…fd26: ✓ ok: 4": the key, a colon,
   then the check mark, though the title already names the actor.
7. On the Invocations tab, the selected "Sequence" toggle has pale
   grey text inside an orange ring, so it reads as disabled, while the
   unselected "Waterfall" looks active.
8. At 760 the card title "Sequence, put h-running" wraps onto two
   lines beside its caption.

Items 4 to 6 the coordinator found later, driving Invoke (ticket 461)
on main 49f8d7d5d at 1440 and 760. Items 7 and 8 it found driving the
Invocations tab (ticket 497) on main 289f26425 at 1280 and 760.

## Expected

1. The copy icon stays on the title's line. The key is the part that
   gives way, cut with "…".
2. "More" stays on the action buttons' row. Where the row cannot hold
   every button, the buttons that do not fit go into "More", and
   "More" never wraps by itself.
3. The sort note reads with the hidden-columns count: on one line with
   it, or left-aligned under it.
4. Each section of the review frame has the same space above its
   label as the frame's other sections.
5. Reason is read-only or disabled, or left out, until Shem records
   reasons, as the key-hint law (decision 1230) does for actions that
   cannot happen.
6. The answer leaves out the key, for example "✓ ok · 4".
7. A selected toggle reads as selected: filled, or dark text, never
   paler than the unselected one.
8. A card's caption goes under its title when the two do not fit on
   one line. The title may wrap; the caption never sits beside a
   wrapped title.

## Done when

- A web walk at 1440 and at 760 checks each of the three by layout:
  - the icon's box shares the title's line;
  - "More" shares the buttons' row;
  - the note is on the count's line or starts at its left edge;
  - each review-frame label has space above it, with no box touching
    the one above;
  - Reason takes no typing, or is absent;
  - the answer line holds no actor key;
  - the selected toggle's text contrast is at least the unselected
    one's;
  - at 760, where a card's title wraps, its caption's box starts below
    the title's box, not beside it (the title is never truncated to
    fit).
- Each check fails first, on main, before the fix.
- The web tier, unit and parity pass (decision 1126: src/web).

## Log

- 2026-12-31: filed by the console lead from the coordinator's drive
  of 208 on main.
- 2027-01-01: items 4 to 6 added by the console lead from the
  coordinator's drive of 461 on main 49f8d7d5d. None blocks 461.
- 2027-01-01: items 7 and 8 added by the console lead from the
  coordinator's drive of 497 on main 289f26425. Neither blocks 497.
- 2027-01-01: item 8's check corrected by the coordinator: it checks
  the caption's place, not that the title is one line, so no fix
  truncates a long title.
