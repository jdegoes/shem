---
id: 203
title: "Console web: the State tab, the scrubber and diffs (C13, C15)"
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

The State tab draws the root state from its Schema (tree, tables for arrays,
money and handles by annotation), with pinned paths, "add as column", "which
turn wrote this", a 2 000-node and 1 MB limit, a scrubber over turns and diffs
between any two (C15). An unreadable actor shows its raw snapshot and the
fingerprint expected and found, with "Deploy a transform" as the primary fix and
Repair as the fallback. Mock: `tabState`, `treeHtml`, `diffHtml`, `scrubber`,
`unreadableState`.

## Expected

- The tab per G-UI §4.1, schema-less (raw JSON) until S7 and without the
  scrubber until S1, saying why.
- Compare two actors side by side (`d` on two marked rows, C15, `web-20`).
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #202 and #193. Step 2 of the map's "Order to build" for the tab; the
  scrubber, diffs between turns and "which turn wrote this" are gains of step 3
  (C15), with #240.
- Degraded state (marked on screen): until #248 the tab is schema-less (raw
  JSON), and until #240 it has no scrubber; each says why.
- Part of #187 (the umbrella). Terminal counterpart: #348.
- Depends on: #202 (actor detail, its header, its trouble and opening on Golem),
  #193 (render untrusted data safely, and the State renderer sandbox).
- Gains with (works without, and adds what each brings when it lands): #248
  (serve an implementation's state Schema), #240 (a turn journal on `shem
  dev`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  44.
- Map items: C13, C15 (`research/console-functionality.md`).
- Guide sections: "State tab (§4.1)"; "4.1 State (C13, C15)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-15-state-tree.png`,
  `web-16-state-pinned-written-by.png`, `web-17-state-table.png`,
  `web-18-state-chart.png`, `web-19-state-raw.png`,
  `web-20-state-compare-actors.png`, `web-21-state-markdown-literal.png`,
  `web-22-state-load-more.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/state-tab.test.ts`: Story tests of tree, table and raw
  views, pins, "add as column", the 2 000-node and 1 MB limits, the comparison
  of two actors; `test/unit/diff.test.ts`: (`Story.check`: a short budget under
  `npm test`, the full one under `npm run properties`) that a diff of two states
  applied to the first gives the second.
- **Integration:** `test/integration/state-tab.test.ts`, against #331's
  throwaway `shem dev` SQLite app with the sample shop: the tab's state matches
  `shem inspect`; two actors compare side by side; an actor whose snapshot no
  longer decodes (the test changes the Schema between two reloads) shows its
  raw snapshot. Degraded: raw JSON without a Schema, and no scrubber, each
  saying why. Gains: `describe("schema")` lands with #248 (typed views, and the
  fingerprints expected and found on an unreadable actor), and
  `describe("scrubber")` with #240 (the state at each turn matches the journal;
  "which turn wrote this").
- **System:** `test/system/web/state-tab.walk.ts`: Playwright, keyboard only:
  compare two actors (`d`), pin, add as column, open an unreadable actor, read
  the degraded notes; a 1 MB state stays under the frame budget (#237). Its
  `describe("scrubber")` block, landing with #240, scrubs and diffs two turns.
  Use case 44 is run end to end by #269; parity with #348 by #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
