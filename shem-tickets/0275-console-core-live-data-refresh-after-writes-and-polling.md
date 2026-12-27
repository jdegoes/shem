---
id: 275
title: "Console core: live data, refresh after writes, and polling budgets (C40, C11)"
state: open
kind: feature
area: [console]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [502, 514, 784]
resolution: null
closed_by: null
---

## Problem

Every write re-renders the header, the band, the open tab and the counts in the
sidebar, header and Checks at once (G-UI §4); views update as turns land (C40),
polling `inspect` where no stream exists, never on Golem, within C11's budgets.
No ticket owns this data layer.

## Expected

- Core's live queries: stream where the provider has one, polling within budget
  where not, invalidation after each write, and a cursor that holds.

## Plan

- Part of #187 (the umbrella).
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue), #191 (`shem console --web`, the local server the browser
  talks to).
- Gains with (works without, and adds what each brings when it lands): #249
  (richer events).
- Map items: C40, C11 (`research/console-functionality.md`).
- Guide sections: "States every screen handles"; "4 Actor detail (C12)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Tests: a write updates every view showing it; polling stops on Golem; a budget
  refuses a scan past it.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
