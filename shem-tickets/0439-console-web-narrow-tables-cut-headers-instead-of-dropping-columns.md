---
id: 439
title: "Console web: narrow tables cut their headers instead of dropping a column"
state: open
kind: bug
area: [console-web, console]
assignee: console-web-dialogs
created: 2026-12-31
updated: 2026-12-31
decisions: [1016, 1135]
resolution: null
closed_by: null
---

## Problem

The coordinator drove main (e49847b24) at 760×700 over the shop seed.
Ticket 432's narrow Events table drops only HANDLE, with the note "1
column hidden at this width: handle". It then cuts three of the headers
it keeps: "WIR…", "METHO…" and "EN…". Decision 1016's rule keeps every
header it draws readable, and decision 1135 says Events fits by that
rule. So `fitHeads` should have dropped METHOD or END too, instead of
cutting headers.

432's walk passes regardless. It checks that no cell runs past the card
and that no cell is cut while another column has room to spare. It never
checks that a header's own text is shown whole. The fit counts each
column's widest cell, so a header wider than its cells is cut.

The same check is missing on the Actors list (ticket 422), whose walk
has the same gap.

## Expected

At every width, every header a table draws shows its whole text. A
column that cannot fit its header is dropped and named in the hidden
columns note, in the table's drop order.

## Plan

- The fit counts a column's width as the wider of its header and its
  widest cell, for Events and the Actors list alike: one rule in the
  core, through `fitHeads`.
- After #208.
- Part of #187 (the umbrella).

## Done when

- **System** (`test/system/web/`):
  - At 760, 1120 and 1440 by 900 over the shop seed, every drawn header
    on the Events table and on the Actors list (alone and beside the
    detail) has `scrollWidth <= clientWidth`.
  - The walk fails first on main e49847b24, at least on Events at 760
    ("WIR…", "METHO…" and "EN…"), and its failure text goes in the Log.
  - After the fix, a hidden column is named in the note.
- **Unit**: `fitHeads` over the generated heads and widths never keeps
  a column narrower than its header. A planted twin that counts cells
  only fails.
- Under decision 1126: unit, web and parity, plus the integration files
  that import `fitHeads` or the heads.

## Log

- 2026-12-31: filed by the console's lead from the coordinator's drive of
  main e49847b24 at 760×700. Assigned to 432's agent, after #208.
