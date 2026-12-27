---
id: 229
title: "Console web: Explain (C22)"
state: open
kind: feature
area: [console-web, claude-agent]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

Explain reads the history around a check or an attempt and explains it, citing
turns (`o-48213`'s 42✗), from Overview's cards, Checks and an attempt.

## Expected

- Explain per C22 from each entry point.

## Plan

- Part of #187 (the umbrella).
- Depends on: #228 (the read-only agent panel), #205 (History, turn detail,
  links to a turn, export and import).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  1, 2.
- Map items: C22 (`research/console-functionality.md`).
- Guide sections: "7 Checks (C21, C22)"; "8 Agent (C33, C34)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Recorded-model tests from each entry point.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
