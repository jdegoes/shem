---
id: 232
title: "Console web: the palette and the keys overlay (C38, C39)"
state: open
kind: feature
area: [console-web, console]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

`Ctrl-K`/`Cmd-K` and `:` open the palette: actions (on the selection too),
views, actors by key, `>` agent prompts, saved investigations, fuzzy. One key
table serves both hosts, host-only keys marked; `?` shows it.

## Expected

- The palette and overlay from core's key table.

## Plan

- Part of #187 (the umbrella).
- Depends on: #195 (the frame), #190 (domain Schemas, the Shem client, commands,
  queries and the copy catalogue).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  5, 48, 67.
- Map items: C38, C39 (`research/console-functionality.md`).
- Guide sections: "Palette and keys (§9)"; "Keys"; "9 Palette (C38)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Every action has a palette entry and a key, tested per action from core's key
  table.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
