---
id: 275
title: "Console core: live data, refresh after writes, and polling budgets (C40, C11)"
state: open
kind: feature
area: [console, console-tui]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [502, 514, 784, 915, 916]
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
  talks to). #336 (the terminal host) comes after it and plugs its client Layer
  into this ticket's Logic, so no web ticket waits on the terminal.
- After #189 (whose live tail is its first form); before the read-only screens
  of step 2 of the map's "Order to build".
- Gains with (works without, and adds what each brings when it lands): #249
  (richer events).
- Map items: C40, C11 (`research/console-functionality.md`).
- Guide sections: "States every screen handles"; "4 Actor detail (C12)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

All in `code/shem-console`, run by its `npm test`; file names proposed.
`Story.check` and `Story.explore` run a short budget under `npm test` and the
full one under `npm run properties`.

- **Unit** (`test/unit/`, #330): `live-data.test.ts`: Story tests that a write
  invalidates every query showing it (header, band, open tab, sidebar and Checks
  counts); the cursor holds while new rows wait; `Story.explore` over write and
  stream orderings finds no stale view; a scan past its budget is refused before
  it starts.
- **Integration** (`test/integration/`, against #331's throwaway `shem dev`
  SQLite app): `live-data.test.ts`: on the throwaway app a write made through
  the core updates each open view; where no stream exists polling `inspect`
  stays within its budget; with the connection set to Golem's capabilities
  (#331's capability stub) polling is off.
- **System**: `test/system/web/live-data.walk.ts` and
  `test/system/tui/live-data.frames.ts`: a write made from the CLI during the
  walk reaches the open view on each host.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
