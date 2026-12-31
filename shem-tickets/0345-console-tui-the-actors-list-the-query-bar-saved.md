---
id: 345
title: "Console TUI: the Actors list, the query bar, saved views and the cost notice (C5, C6, C7, C11)"
state: open
kind: feature
area: [console-tui]
assignee: console-tui-list
created: 2026-12-30
updated: 2026-12-31
decisions: [502, 514, 757, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

The Actors list (`research/console-interaction-guide.md`, "3 Actors (C5, C6, C7,
C11, C45, C46)") is paged and sorted by last activity, with its query bar (`/`),
completion and errors that point at the token (#199), saved views (C7), marks
(`Space`), the "12 new · show" hold (decision 757), and the cost notice before
a scan that wakes many actors (C11). The web builds it in #200; the terminal
draws it as a table with a cursor, the detail beside it at 140 columns, and the
query bar at the top of the list.

## Expected

- The list, query bar, completion and errors, marks, `d` to compare two marked
  rows, `*` for all matching, the write keys on the focused or marked rows, `c`
  with no row for New actor, over #200's and #199's Logic.
- Saved views from `:` and the palette, opened as links (`shem console
  /actors?q=...`, C7).
- The cost notice and the Golem cap (C11) before a scan, with the count of
  requests.
- Narrow widths: columns drop in the design's order, never the status.
- Compare two actors (use case 45): `Space` on two rows of one type, then `d`,
  opens both states side by side in State (#348) with the differing paths
  marked; "add as column" there adds the differing path to this list.

## Plan

- After #339, #340 and #189 (whose first slice drew this list); needs #200 (the
  list's Logic), #199 (the query language) and #275 (live data).
- Step 2 of the map's "Order to build" (`research/console-functionality.md`).
- Web counterpart: #200 (and #199 for the query bar); it owns the Logic, and
  this ticket is its terminal view.
- Gains with (works without, and adds what each brings when it lands): #250
  (actor status, with the code revision), #251 (server-side queries over actors
  and calls). Until then: the query runs over one loaded page and the footer
  says so; "All N matching" is "load all to act".
- Map items: C5, C6, C7, C11 (`research/console-functionality.md`).
- Guide sections: "Actors (§3)"; "3 Actors (C5, C6, C7, C11, C45, C46)"
  (`research/console-interaction-guide.md`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #380:
  5, 45, 51, 65, 68.
- TUI mock frames (`console/mocks/tui/frames/`):
  `01-actors-no-phantom-attempt.txt`, `38-actors.txt`,
  `39-actors-completion.txt`, `40-actors-error.txt`, `41-actors-marked.txt`,
  `109-staging-cost.txt`, `113-narrow-actors.txt`,
  `273-actors-golem-capped.txt`, and the rest of the map's trace for C5, C6, C7
  and C11.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/actors.play.ts` (`OpenTuiPlay`, FFI-free, on Node):
  `/` and completion, an error pointing at its token, `Space` marks, `*`, `d` on
  two marks of one type (and its refusal on two types), the hold behind "N new ·
  show" while the cursor has moved; the column-drop order is tested on
  `src/tui/layout.ts` in `test/unit/tui/actors-layout.test.ts` (pure).
- **Integration:** `test/integration/tui/actors.test.ts`, the terminal view over
  the real Shem client against #331's throwaway `shem dev` SQLite app:
  - `type:order` returns the seed's orders and says where it ran (over one
    loaded page, the footer says so, until #251);
  - a saved view reopens from its link (`shem console /actors?q=...`);
  - the cost notice counts the requests a scan would make; the Golem cap through
    #331's capability stub;
  - `d` on two seeded orders opens the comparison with the paths that differ;
  - `status:defect attempt.version:v14` returning the incident's 23 lands with
    #240 and #258 as `describe("incident")`; until then those terms answer "not
    available on this connection".
- **System:** `test/system/tui/actors.frames.ts` (owned here; the real TUI on
  Bun under a pty, per #333): the list at 80×24, 120 and 140 columns (split),
  the query error, the cost notice, marked rows, and use case 45's steps 1 to 3
  and 5 (query, mark, `d`, add as column). Its scenarios join #334's parity
  check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's Actors list, query bar, compare and saved views, per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: assigned to the console-tui-list branch, ticket 426's
  agent (the terminal host's), which numbers its decisions 974 to 979,
  each citing 345 (decision 974).
