---
id: 220
title: "Console web: the Timers screen (C9)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [742, 784]
resolution: null
closed_by: null
---

## Problem

Timers lists triggers by due time as a list or a calendar, overdue ones marked,
with cancel; Golem's are partial (decision 742).

## Expected

- The screen per G-UI §5.2, dates in the user's time zone with the connection's
  offset shown.

## Plan

- Part of #187 (the umbrella).
- Depends on: #195 (the frame).
- Gains with (works without, and adds what each brings when it lands): #208 (the
  dialog frame, confirmation, refusals, stale guard and copy as command).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  17, 61.
- Map items: C9 (`research/console-functionality.md`).
- Guide sections: "Timers (§5.2)"; "5.2 Timers (C9)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-29-timers-tab.png`,
  `web-55-timers.png`, `web-56-timers-calendar.png`,
  `web-118-cancel-timer-done.png`, `web-192-golem-cancel-timer.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Walk tests; overdue on Golem in a granted slot.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
