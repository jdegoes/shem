---
id: 458
title: "Console web: the detail title's copy icon, \"More\" and the list's sort note each wrap onto a line of their own"
state: closed
kind: bug
area: [console-web]
assignee: console-web-fit-458
created: 2026-12-31
updated: 2027-01-01
decisions: [1261]
resolution: fixed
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
- 2027-01-01: the walk. `test/system/web/detail-fit.walk.ts` drives
  each item at 1440x900, with the list beside the detail, and at
  760x900. At 760 the list check runs on the list screen alone.
  Items 7 and 8 use 497's played running invocation behind the
  capability stub. The checks are new functions in
  `layout-checks.ts`: `headFitOf`, `noteFitOf`, `frameFitOf`,
  `answerFitOf`, `toggleFitOf` and `captionFitOf`.
- 2027-01-01: fail-first, on main 35cfed9f2's code, through the runner
  (`--changed origin/main`, exit 1). Every item failed where the
  ticket says it does:
  - 1, both widths: `the copy icon is off the title's line: icon
    136.5..152.5, title 95.0..126.5` (at 1440).
  - 2, at 1440: `"More" is off the buttons' row: More 194.5..220.5,
    7 of 7 buttons at 162.5..188.5`.
  - 3, both widths: `the sort note is detached from the count: note at
    x 510.2, y 133.0; count at x 300.8, y 110.0` (at 1440).
  - 4, both widths: `label "Reason…" is 0.0 px below p "This runs even
    if counter crea…"`, and 0.0 px between each of the frame's five
    parts.
  - 5, both widths: `Reason takes typing`.
  - 6, both widths: `the answer holds the key:
    "create:0eadcbf8-…: ✓ ok: 6"`.
  - 7, both widths: `the selected toggle "Sequence" reads paler than
    "Waterfall": contrast 1.99 against 18.26`.
  - 8, at 760: `the caption "calls and ends across actors" sits beside
    the title "Sequence, put h-running", wrapped on 2 lines`.

  `evidence/ticket-458/fail-first.log.gz`.
- 2027-01-01: the fixes (decision 1261).
  1. The status, title and copy icon form one group that never wraps
     (`.ad-name`), so the key is cut with "…".
  2. The detail's fold is judged by its own room. Beside the list,
     the web passes `foldPx`, the window width at which the detail
     alone would have its pane's room. At 1440 its actions fold into
     "More".
  3. The hidden-columns count and the sort note are one group
     (`.barnote`). The note follows the count, beside it or under its
     left edge.
  4. The frame's parts get the form's gap.
  5. Reason is disabled where Shem records no reason.
  6. An answer line leads with the key only when several actors
     answer (`InvokeAnswerLine.line`, used by both hosts). A result
     reads `✓ ok · <answer>`.
  7. The toggle buttons are `.btn.sm`, and the chosen one is filled in
     the text colour.
  8. The Invocations card heads wrap whole.

  The website's CLI guide shows the new answer line. The write
  dialog's Reason field has the same shape as item 5. It is ticket
  517, outside this ticket.
- 2027-01-01: tiers, under decision 1126 (src/core, src/web, src/tui),
  each its own step on the machine's lock.
  - `--changed origin/main` chose unit, integration, web, tui and
    parity, and passed (exit 0). Unit took 9 s, integration 49 s, web
    152 s (28 files), tui 116 s and parity 47 s.
  - `--properties --changed origin/main` passed (exit 0). Web on
    Firefox took 230 s and web on WebKit 224 s, both with the new
    walk. Unit full, web timing, tui timing, integration full, golem
    actor detail and web on Cluster also passed.
  - The website's `npm test` passed: 42 pages, 0 broken links.

  `evidence/ticket-458/changed.runner.txt` and
  `properties.runner.txt`. Closed.
- 2027-01-01: CI, added by the console lead (decision 1203): the first
  green console run after this landing is run 53188815595 on Shem
  84fd0a3 (main c4a0a0436, which has this landing), with all 8 jobs
  green, Intel properties included. It was held while the two red Intel
  Firefox runs (7c2c76a, 938d2ec) were looked into. Those reds came on
  code that this run later passed, so they are intermittent and tracked
  in ticket 549, not caused by this landing.
