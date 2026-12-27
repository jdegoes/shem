---
id: 216
title: "Console web: Cancel, interrupt and restart (C31)"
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

Cancel interrupts a submitted call by its receipt (`shem cancel`, ticket 70) or
a timer (`shem timers cancel`); interrupt stops an invocation an actor serves
(S6). The dialog says it cannot be undone and what the interrupt cascades to. On
`shem serve` and `dev`, Restart restarts the application (`shem restart`,
`--crash`) to show recovery (`web-09`).

## Expected

- The dialogs per G-UI §4.13 and Restart.

## Plan

- Part of #187 (the umbrella).
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #247 (interrupt an invocation from outside).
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

- Walk tests: cancel a receipt, interrupt an invocation, restart with `--crash`
  and see recovery.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
