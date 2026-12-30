---
id: 220
title: "Console web: the Timers screen (C9)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [742, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Timers lists triggers by due time as a list or a calendar, overdue ones marked,
with cancel; Golem's are partial (decision 742).

## Expected

- The screen per G-UI §5.2, dates in the user's time zone with the connection's
  offset shown.
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #364.

## Plan

- After #189; needs #195 and #208 (cancel). Step 2 of the map's "Order to
  build"; cancel is a write over today's `shem timers cancel`.
- Degraded state: On Golem the list is partial (decision 742), and the screen
  says so.
- Terminal counterpart: #364.
- Part of #187 (the umbrella).
- Depends on: #195 (the frame), #208 (the dialog frame, confirmation, refusals,
  stale guard and copy as command).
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

- **Unit** (`test/unit/`): `timers.test.ts` (Story: list and calendar, overdue
  marked, Golem's partial list said so; pure: dates in the user's time zone
  with the connection's offset shown, over generated zones and instants, DST
  edges included).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `timers.test.ts`: the list matches `shem timers`; cancel removes
  the timer; on #331's capability stub (`test/fixture/capability-stub.ts`)
  playing Golem, the screen says the list is partial.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `timers.walk.ts`: list, calendar and cancel. Under `npm run
  properties`, overdue timers on Golem, on a throwaway Golem server that
  shem-golem's harness starts. Use cases 17 and 61 run end to end in #269.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
