---
id: 338
title: "Console TUI: the component set and palette-index themes"
state: closed
kind: feature
area: [console-tui]
assignee: agent-console-tui-host
created: 2026-12-30
updated: 2026-12-31
decisions: [784, 915, 916, 962]
resolution: fixed
closed_by: null
---

## Problem

The web's components (#194) are built on Effect UI's kit, which is DOM and ARIA
based and, by inference, web-only (`research/console-ui-effect-ui.md`, "Kit").
The terminal has OpenTUI's elements (`box`, `scrollbox`, `text`, `span`,
`input`, `textarea`, `select`, `tabSelect`, `code`, `diff`, `markdown`) and no
third-party widgets: the status chip, key cap, table with a cursor, dialog
shell, typed confirmation, sparkline, toast and the state screens are ours to
build. Colour must come from palette indices so the user's theme applies
(`research/console-interaction-guide.md`, "The frame", "TUI").

## Expected

- A terminal component set in `src/tui/`, each drawn from a core model (the
  same one the web's component draws): status chip (glyph and word), key cap,
  copy-as-command block, dialog shell, typed-confirmation field, virtualised
  table with a cursor and marks, tree, sparkline, breadcrumb, tabs, toast line,
  and the loading, error, unsupported and empty states.
- Colours as palette indices: clay for focus and live, sage ok, rose defect,
  gold caution, dim muted; a theme maps roles to indices, nothing in a view
  names a colour.
- A gallery screen (behind a developer flag) of every component and state,
  the base of the frame snapshots.

## Plan

- After #189 and #336; needs #194 (the component models it shares with the
  web). #188 (the design pass) covers the terminal too; its baselines feed
  the frame snapshots when it lands.
- Step 2 of the map's "Order to build": every screen uses it.
- Web counterpart: #194.
- Map items: C41 (`research/console-functionality.md`).
- Guide sections: "The frame" ("TUI"); "Status and glyphs (both hosts, C41)"
  (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `38-actors.txt`,
  `60-retry.txt`, `117-xterm-16.txt`, `118-no-color.txt`.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/components.play.ts` (`OpenTuiPlay`, FFI-free, on
  Node): each component's keys (the table's `j`, `k`, `g`, `G`, `Space`; the
  tree's `h`, `l`; the typed field); `test/unit/tui/theme.test.ts` (pure): every
  role maps to a palette index in each colour depth, and no file in `src/tui/`
  names a colour (a scan, failing on a planted literal); the table's
  virtualisation mounts only the rows the layout model gives it.
- **Integration:** `test/integration/tui/components.test.ts`, the terminal view
  over the real Shem client against #331's throwaway `shem dev` SQLite app with
  the sample shop: the gallery fed live rows from the fixture (actors and an
  actor's state) draws each component without a layout error; a job row comes
  with #266, until then the gallery's job row reads from the component's model
  alone.
- **System:** `test/system/tui/components.frames.ts` (frames of the real TUI on
  Bun at 80×24 and 140 columns, per #333): the gallery at 80×24 and 140 columns,
  in 256 colours, 16 colours and `NO_COLOR`; each state's frame keeps its glyph
  and word. Its scenarios join #334's parity check.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document the
  terminal's component gallery and theme roles, per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-30: built (decision 962). The component models are in
  `src/core/components.ts`, written here because #194's are not built
  yet, for the web to draw too. The terminal's set is in
  `src/tui/components.ts`, its theme roles in `src/tui/theme.ts`, and the
  gallery in `src/tui/gallery.ts` (`SHEM_CONSOLE_GALLERY=1`). Three
  statuses join the table for the states: loading, unsupported and
  empty. `views.ts` and `first-run.ts` now name roles, not colours.
- Tests: unit `test/unit/tui/components.play.ts` (the table's `j`, `k`,
  `g`, `G` and `Space`, with only the window's rows mounted; the tree's
  `h` and `l`; the typed field) and `test/unit/tui/theme.test.ts` (every
  role in each depth; the colour scan, which fails on planted literals);
  integration `test/integration/tui/components.test.ts` (the gallery over
  the sample shop's live rows, every page within the fit rule; a refused
  token draws the error state); system
  `test/system/tui/components.frames.ts` (80×24 and 140×40 in 256, 16
  and `NO_COLOR`: every chip and state keeps its glyph and word, with no
  RGB, no index past 15 in 16 colours, and no colour at all in none);
  and two parity scenarios, "the component gallery (#338)". The web's
  gallery is #194's and joins parity when it lands. #188's baselines feed
  the frame snapshots when that ticket lands. Closed.
- 2026-12-31: the record of runs (the audit of closed console tickets): Console
  CI run 52905047948 on jdegoes/shem (f08982d, main at b74215988) passed `npm
  test` and `npm run properties` on all four runners, with this ticket in it;
  the website's `npm test` passed on main at 683993d8d (42 pages and llms.txt, 0
  broken links), so this ticket's docs build and link.
