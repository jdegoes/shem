---
id: 195
title: "Console web: the frame (top bar, sidebar, panes, status bar, routing, narrow widths)"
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

Every screen sits in the frame of G-UI "The frame › Web": the top bar
(connection switcher with colour band and writes-off lock, breadcrumb, search,
the live indicator `● live`, `○ paused`, `◐ stale` with its word, the agent
button, the user menu), the sidebar (`Ctrl-\` collapses it; sections with
counts, Checks' count, the Jobs badge, Runners, saved views), the main area with
a resizable right pane (`o` toggles full width), the docked agent panel, and the
status bar (capabilities in brief, the running job's chip, last update, `?
keys`). Below 1200px the header folds behind `⋯`, actions fold into More and the
agent panel overlays the content (`web/NOTES.md`, "Narrow"). Round 30 found the
mock's job links dropping view state and the Jobs badge disagreeing with the
chip (the fixture now derives `F.jobBadge` from `F.jobChip`).

## Expected

- The frame as specified; the user menu names the signed-in identity the audit
  records.
- Every link built by one route function that keeps the view's state; a dialog
  replaces the history entry, it does not push one.
- The job chip and the sidebar badge from the same core model, as the fixture's
  `F.jobBadge` and `F.jobChip` are.

## Plan

- Part of #187 (the umbrella).
- Depends on: #194 (component library and themes), #190 (domain Schemas, the
  Shem client, commands, queries and the copy catalogue), #275 (live data,
  refresh after writes, and polling budgets).
- Map items: C7, C40 (`research/console-functionality.md`).
- Guide sections: "The frame"; "Focus and Esc"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-01-connect.png`,
  `web-06-overview.png`, `web-80-agent-1024.png`, `web-81-actor-1024.png`,
  `web-88-stale.png`, `web-98-error.png`, `web-307-session-job-abort.png`,
  `web-308-session-job-guard.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Walk tests open every link from every list and check no other view's state
  changed; narrow-width tests at 1024 and 800px.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
