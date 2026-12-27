---
id: 201
title: "Console web: aggregates and defects by cause (C45, C46)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784, 818]
resolution: null
closed_by: null
---

## Problem

Aggregates are views over many actors (counts by a state path's values, a
field's spread, time from one mode to the next). Defects by cause groups failed
actors by signature: the message with its literals masked, the handler and the
version of the latest attempt; each group has its count, first and latest
attempt, one example, and opens a query naming all three. Mock: `aggregateView`,
`causesNow`.

## Expected

- Both per the map, with the cost notice when they wake actors, and each cause's
  fixes (a job when a version fixes it; What-if and Edit for a request defect,
  decision 818).
- Cause masking lives in core, for the TUI and the agent.

## Plan

- Part of #187 (the umbrella).
- Depends on: #200 (the Actors list, saved views and the cost notice).
- Gains with (works without, and adds what each brings when it lands): #240 (a
  turn journal on `shem dev`), #251 (server-side queries over actors and calls).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  3, 26, 72.
- Map items: C45, C46 (`research/console-functionality.md`).
- Guide sections: "3 Actors (C5, C6, C7, C11, C45, C46)"; "7 Checks (C21, C22)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-108-actors-aggregate-mode.png`,
  `web-109-actors-aggregate-total.png`, `web-266-defects-by-cause.png`,
  `web-267-query-error.png`, `web-268-agent-by-cause.png`,
  `web-297-actors-aggregate-mode-time.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Unit tests for masking (numbers, keys, quoted values); walk tests over two
  causes.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
