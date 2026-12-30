---
id: 216
title: "Console web: Cancel, interrupt and restart (C31)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Cancel interrupts a submitted call by its receipt (`shem cancel`, ticket 70) or
a timer (`shem timers cancel`); interrupt stops an invocation an actor serves
(S6). The dialog says it cannot be undone and what the interrupt cascades to. On
`shem serve` and `dev`, Restart restarts the application (`shem restart`,
`--crash`) to show recovery (`web-09`).

## Expected

- The dialogs per G-UI §4.13 and Restart.
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #360.

## Plan

- After #189; needs #208. Step 7 of the map's "Order to build" (writes: C31
  with C23, first).
- Degraded state: Cancel of a receipt or a timer and Restart work over today's
  routes (`shem cancel`, `shem timers cancel`, `shem restart`); until #247
  (blocked) lands, interrupt is shown disabled with its reason, the marked
  degraded state.
- Terminal counterpart: #360.
- Part of #187 (the umbrella).
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command).
- Gains with (works without, and adds what each brings when it lands): #247
  (interrupt an invocation from outside).
- Bulk cancel lands with #222, as `describe("cancel")` in #222's files.
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  15, 37, 56.
- Map items: C31 (`research/console-functionality.md`).
- Guide sections: "Cancel and interrupt dialog (§4.13)"; "4.13 Cancel and
  interrupt (C31)" (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-09-overview-local-restart.png`,
  `web-47-dialog-cancel.png`, `web-118-cancel-timer-done.png`,
  `web-124-bulk-cancel-marked.png`, `web-153-bulk-all-cancel.png`,
  `web-162-calls-cancel-receipt.png`, `web-163-calls-interrupt-open.png`,
  `web-170-calls-after-cancel.png`, `web-171-calls-after-interrupt.png`,
  `web-192-golem-cancel-timer.png`, and 1 more in the map's trace for C31.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `cancel.test.ts` (Story: the dialog says it cannot be
  undone and names the cascade; Restart only on `shem serve` and `dev`;
  interrupt disabled with its reason without S6; the printed `shem cancel` and
  `shem timers cancel` shell-quote a receipt or key holding a quote, a space,
  `$(…)` and a newline).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `cancel.test.ts`: a submitted call cancelled by its receipt ends
  cancelled in `shem calls`; a timer cancelled is gone from `shem timers`;
  Restart with `--crash` restarts the app and its actors recover; before #247,
  interrupt calls no route.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `cancel.walk.ts`: cancel a receipt, cancel a timer, restart
  with `--crash` and see recovery, and interrupt shown disabled with its reason.
  Use cases 15, 37 and 56 run end to end in #269.
- Lands with #247: `describe("interrupt")` in `cancel.test.ts` and
  `cancel.walk.ts` (an invocation interrupted, its cascade as the dialog said).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
