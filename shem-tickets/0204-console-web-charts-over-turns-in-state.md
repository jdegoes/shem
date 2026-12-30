---
id: 204
title: "Console web: charts over turns in State (C13's charts)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

C13 draws numeric paths over turns as charts (`chartOverTurns`). The map builds
them last (step 8).

## Expected

- Charts per C13, accessible as a table too.
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #203 and #240. Step 8 of the map's "Order to build"; other providers
  are a gain with #241.
- Degraded state (marked on screen): until #241 lands on a provider, the chart
  offers itself only on `shem dev` and says so elsewhere.
- Part of #187 (the umbrella). Terminal counterpart: #382.
- Depends on: #203 (the State tab, the scrubber and diffs), #240 (a turn journal
  on `shem dev`).
- Gains with (works without, and adds what it brings when it lands): #241 (the
  turn journal on every provider, its format settled).
- Map items: C13 (`research/console-functionality.md`).
- Guide sections: "4.1 State (C13, C15)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/charts.test.ts`: Story tests of a numeric path over
  turns, its table form, gaps where a turn lacks the path.
- **Integration:** `test/integration/charts.test.ts`: a chart's points over
  #331's throwaway `shem dev` SQLite app equal the journal's values at each
  turn. Degraded: on a connection without a journal, played by #331's
  capability stub, the chart is not offered and says why. Gain: a
  `describe("every provider")` block lands with #241.
- **System:** `test/system/web/charts.walk.ts`: Playwright opens a chart from a
  path, switches to its table, and an axe pass (`@axe-core/playwright`) on the
  chart has no violation.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
