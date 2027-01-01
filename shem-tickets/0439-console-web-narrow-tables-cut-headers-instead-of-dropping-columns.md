---
id: 439
title: "Console web: narrow tables cut their headers instead of dropping a column"
state: closed
kind: bug
area: [console-web, console]
assignee: console-web-dialogs
created: 2026-12-31
updated: 2027-01-01
decisions: [1016, 1135, 1157]
resolution: fixed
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
- 2026-12-31: built on 441's `fitCard` (decision 1157). The core's
  `headsWithin` makes each head as wide as the wider of its header and
  its cells. A header is its label, a sort's arrow and, on the web, a
  state column's remove button. `fitHeads` fits by it, so both tables
  and both hosts use one rule. The web measures the headers' `ch` with
  a `.headprobe` in their label face, as 441 measures the cells'. It
  is 7.5625px beside 7.5px cells on macOS Chromium. `hiddenNote` and
  the views now match heads by id, because a widened head is a new
  object. Web columns go up to `COL_MOST` (160 cells), so a state
  column as wide as its path's header is drawn whole.
- 2026-12-31: the new walk `test/system/web/table-heads-shop.walk.ts`
  runs at 760, 1120 and 1440 by 900 over the shop seed. It covers
  Events and the Actors list, alone with `state.total` added and
  beside the detail. It was run on a worktree at e49847b24 and failed
  first there. Events failed at 760, 1120 and 1440. At 760, `WIRE`'s
  text was 30.25px in a 30px box, `METHOD`'s 45.36px in 45px and
  `END`'s 22.69px in 22.5px: the drive's "WIR…", "METHO…" and "EN…".
  At 1120 and 1440 `HANDLE` was cut as well. The list at 1120 and 1440
  failed on `state.total ×` (scrollWidth 129 > clientWidth 114).
  `scrollWidth <= clientWidth` alone did not see the Events cuts,
  because it rounds a quarter pixel away. So the walk asserts it and
  also measures each header's text against its content box to a
  hundredth of a pixel. That run also flagged the list's mark header.
  Its label is for a screen reader only and out of the flow, so the
  walk now leaves it out; the 760 list case at e49847b24 is not
  counted as evidence. After the fix all 6 cases pass, along with
  432's `events-shop.walk.ts` and `actors-list.walk.ts` (23 tests).
  At 760, Events drops a column (the handle), and the note names it.
- 2026-12-31: unit `test/unit/head-fit.test.ts` covers every class of
  head: each label, a header shorter than, as long as and longer than
  its cells, each sort order, built-in and state, kept and dropped,
  and the mark. It runs over each face (the terminal, the web at four
  measures, and unmeasured) and rooms from 0 to 196. Laws: no column
  is kept narrower than its header; what is kept fits the room; a
  wider room keeps everything a narrower room kept; the note names
  what went, in order. A planted twin that counts cells only keeps a
  column narrower than its header, and it fails. The decision blocks
  test now lists 439 in the 1150 block.
- 2027-01-01: closed. Merging main brought in 225's Deploys table,
  which also fits by `fitCard`. It now finds its heads by id and
  measures its headers too. Tiers (decisions 1126 and 1127):
  - The change reaches the core (actor-list.ts, events.ts, deploys.ts,
    screens.ts) and src/web, so unit, integration, web, tui and parity
    ran; acceptance was skipped.
  - `node test/run.mjs --changed origin/main`, with main at
    3a9d60a6f merged, passed every tier chosen, exit 0, before the
    Deploys merge.
  - The first `--properties --changed origin/main` ran on a tree from
    before 463. It stopped at web on Firefox after 2432 s with 47
    `page.goto: Timeout 30000ms exceeded` failures across 8 files.
    Run directly on Firefox, `frame.walk.ts` passed 13 of 13, exit 0,
    and `table-heads-shop.walk.ts` passed 6 of 6, exit 0
    (`/private/tmp/claude-501/s/742072574082/scratchpad/m439/ff.log`).
    So the timeouts came from the environment, not from 439.
  - After merging main at b88778db2, `--properties --changed
    origin/main` passed every tier chosen, exit 0: unit (full budgets),
    web timing, web on Firefox and WebKit, tui timing, integration
    (full), golem actor detail and web on Cluster.
  - `--changed b88778db2` (the main merged, since main moved on
    during the run) passed unit (45 files), integration (27), web (23
    walks), tui and parity, exit 0.
  - The website's `npm test`, exit 0; markdownlint, exit 0.
  - Rebased onto main at 4d8006d8b, where actor-list.ts, deploys.ts,
    events.ts, style.ts and views.ts had changed too (decision 1051).
    tsc exit 0, unit 747 passed. `--changed origin/main` passed unit
    (46 files), integration (27), web (24 walks), tui and parity,
    exit 0, skipping acceptance. Properties is not rerun: it passed
    at b88778db2, and the merged files are ones Chromium covers.
- 2027-01-01: decision 1203's CI line, added by the console lead:
  Console run 53122538481 on jdegoes/shem db7d069, the first green
  run at or after this ticket's sync db7d069, all 8 jobs green.
