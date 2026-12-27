---
id: 203
title: "Console web: the State tab, the scrubber and diffs (C13, C15)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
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

## Plan

- Part of #187 (the umbrella).
- Depends on: #202 (actor detail, its header, its trouble and opening on Golem),
  #193 (render untrusted data safely, and the State renderer sandbox), #240 (a
  turn journal on `shem dev`).
- Gains with (works without, and adds what each brings when it lands): #248
  (serve an implementation's state Schema).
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

- Walk tests: scrub, diff two turns, compare two actors, pin, add as column,
  open an unreadable actor; a 1 MB state stays responsive.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
