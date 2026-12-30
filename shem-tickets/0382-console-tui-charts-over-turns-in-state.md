---
id: 382
title: "Console TUI: charts over turns in State (C13's charts)"
state: open
kind: feature
area: [console-tui]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

C13 draws a numeric path over turns as a chart (the map builds it last, step
8). The web draws it in #204. A terminal has no canvas: the chart is text, a
sparkline or a block chart, and must never be only a picture.

## Expected

- From a numeric path in State (#348), "chart over turns" draws its values as a
  block chart sized to the pane, with the values as a table beneath; `NO_COLOR`
  and 16 colours keep it readable (#341).
- Gaps where a turn lacks the path are drawn as gaps, not zeros.
- **Degraded state, marked on screen:** without the journal on a provider, the
  chart is offered only on `shem dev` (#240) and says so elsewhere, as the web's
  does.

## Plan

- After #348 and #204 (the charts' Logic, in the core). Step 8 of the map's
  "Order to build" (`research/console-functionality.md`).
- Gains with: #241 (the turn journal on every provider); on `shem dev` it needs
  #240's journal, which is step 3, before it.
- Web counterpart: #204; it owns the Logic, and this ticket is its terminal
  view.
- Map items: C13 (`research/console-functionality.md`).
- Guide sections: "4.1 State (C13, C15)"
  (`research/console-interaction-guide.md`).
- TUI mock frames (`console/mocks/tui/frames/`): `45-state-chart.txt`.
- Part of #187 (the umbrella).
- Mock reference: `console/mocks/tui/frames.js` and its text frames in
  `console/mocks/tui/frames/` (open `console/mocks/tui/index.html` from disk;
  `#frame/<id>` opens one frame, `?mode=` picks the colour mode); they are the
  reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/tui/charts.play.ts` (`OpenTuiPlay`: the chart opens from
  a path and `Esc` closes it) and `test/unit/tui/chart-text.test.ts` (the pure
  text renderer in `src/tui/layout.ts`: values to blocks at a given width, gaps
  kept, the table beneath equal to the values).
- **Integration:** `test/integration/tui/charts.test.ts`: over #331's throwaway
  `shem dev` SQLite app with the journal (#240), the chart's points equal the
  journal's values at each turn; on the capability stub playing a provider
  without the journal, the chart says why it is not offered.
- **System:** `test/system/tui/charts.frames.ts` (on Bun, per #333): the chart
  and its table at 80×24 and 140 columns, in 256 colours, 16 colours and
  `NO_COLOR`; a parity scenario in #334 against #204's chart.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
