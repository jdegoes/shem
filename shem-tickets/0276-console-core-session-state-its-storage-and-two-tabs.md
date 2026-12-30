---
id: 276
title: "Console core: session state, its storage and two tabs"
state: open
kind: feature
area: [console, console-tui]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

The session's write log (for `u` and for rerun answers), the observed tape, "501
disables this write", dialog drafts and saved investigations all need a home;
the mock keeps them in the URL and `sessionStorage`.

## Expected

- Where each lives (backend, job service, browser or the terminal's process),
  how long, and how two tabs on one connection stay in step.

## Plan

- Part of #187 (the umbrella).
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue), #191 (`shem console --web`, the local server the browser
  talks to), and #336 (the terminal host, whose session lives with it).
- After #189; before step 7's writes of the map's "Order to build" (`u` and
  rerun answers need it).
- Map items: C40 (`research/console-functionality.md`).
- Guide sections: "The frame"; "Toasts and notifications (The frame)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

All in `code/shem-console`, run by its `npm test`; file names proposed.
`Story.check` and `Story.explore` run a short budget under `npm test` and the
full one under `npm run properties`.

- **Unit** (`test/unit/session.test.ts`): the write log, tape, "501 disables
  this write", drafts and investigations as core state with their lifetimes;
  `Story.check` that a session encoded and decoded is unchanged.
- **Integration** (`test/integration/session.test.ts`, against #331's throwaway
  `shem dev` SQLite app): two clients on one connection see one write log; it
  survives a reload of the backend. Before #242 and #244 land, the write log
  records today's writes (an invoke, as `shem call` makes it, and a cancel),
  and `u` opens Rewind disabled with its reason; "undo after a reload" is a
  named `describe` block that lands with #244.
- **System:** `test/system/web/session.walk.ts` (two Playwright tabs see one
  write log) and `test/system/tui/session.frames.ts` (the write log after the
  TUI restarts), each with the "undo" block landing with #244.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
