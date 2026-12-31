---
id: 441
title: "Console web: on Linux, the Actors list beside the detail runs under the detail's pane"
state: open
kind: bug
area: [console-web, console, ci]
assignee: console lead
created: 2026-12-31
updated: 2026-12-31
decisions: [1014, 1016]
resolution: null
closed_by: null
---

## Problem

CI run 52975614113 on jdegoes/shem 325d14e (main e49847b24, the train of
tickets 435, 432 and 431) failed on both Linux jobs, ubuntu-24.04 and
ubuntu-24.04-arm, in the web tier. Each job had the same two failures in
`test/system/web/actors-list.walk.ts:173`, "the Actors screen beside the
detail", at 1120px and at 1121px:

```text
at 1120px: 39 overlaps of the list's boxes and the detail's
{"x":196,"y":245,"w":466,"h":215.5} under {"x":653,"y":64,"w":451,"h":708}
```

The list's table is 466px wide and ends at x=662, but the detail's pane
starts at x=653. Both macOS jobs passed the web tier.

What the code shows: beside the detail, the web list draws
`besideHeads(s.heads)` (`src/web/views.ts`), but it never fits those
columns to the column's room. `besideHeads`'s own comment says "then
fitted to its room (decision 1016)". Every column it keeps is a fixed
`n ch` plus its padding (ticket 424). So when the sum of those columns
is wider than the split's list column, the fixed table runs past its
card. `listRoom` also assumes 8px cells, which is not the real width of
the face's `ch`.

Inference, not yet verified: Linux's monospace face has a wider `ch` than
macOS's. That puts the kept columns past the list's column at 1120px on
Linux, while on macOS they still fit.

## Expected

At every width, beside the detail, the list keeps only the columns that
fit its column's measured width, and nothing of it runs under the
detail. The columns it drops are named in the hidden-columns note, as
at full width (ticket 422). The room is counted from the real layout:
the card's width and the cells' `ch`, both measured in the browser, not
assumed.

## Plan

- The web host measures the list card's inner width and the cells'
  `ch` in pixels, and counts the room as cells of that `ch`. This
  applies alone and beside the detail, for the Actors list and Events.
- Beside the detail, the list keeps `fitHeads(besideHeads(heads),
  room)`, as decision 1016 says.
- Reproduce first: the walk fails on Linux Chromium in the Docker image
  of `scripts/linux-test.sh` before the fix, and passes after it.

## Done when

- **System**: `actors-list.walk.ts`'s "beside the detail" walk fails on
  main 30c9e39fd in the Linux container at 1120px, and its failure text
  goes in the Log. After the fix it passes there and on macOS.
- **Unit**: the room from a measured card width and `ch` is a pure
  function, with laws: a wider card never yields less room; the room
  times `ch` never exceeds the card. A planted twin that assumes 8px
  cells fails a case with a `ch` of 8.4px.
- Under decision 1126: unit, web and parity on macOS; the web tier in
  the Linux container; and a CI run green on all four runners, which
  also closes tickets 435 and 418.

## Log

- 2026-12-31: filed by the console's lead from CI run 52975614113, which
  the coordinator reported red. 435 and 418 stay open until a Console run
  is green on all four runners.
