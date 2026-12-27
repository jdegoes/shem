---
id: 221
title: "Console web: Events, the live tail (C10)"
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

Events shows each delivery as it happens in Shem's wire names, filtered by the
query language, paused and resumed, rate-capped ("1 000 of 1 920", 32 wires/s
shown). Where no stream exists it polls `inspect` and marks what changed, except
on Golem, where polling stays off (C11).

## Expected

- The tail per G-UI §5.3, with the unsupported state where a provider has none.

## Plan

- Part of #187 (the umbrella).
- Depends on: #195 (the frame), #191 (`shem console --web`, the local server the
  browser talks to), #199 (the query language).
- Gains with (works without, and adds what each brings when it lands): #249
  (richer events), #262 (serve `events`), #264 (a live tail without
  `--wrangler`), #265 (a live tail across actors).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  28.
- Map items: C10 (`research/console-functionality.md`).
- Guide sections: "Events (§5.3)"; "5.3 Events (C10)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-57-events.png`,
  `web-114-cluster-events.png`, `web-220-events-paused.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- A test at the cap; the polling fallback on Cluster.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
