---
id: 210
title: "Console web: the Rewind dialog (C25)"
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

Rewind sets the root state to its state after turn N as a new turn (history
kept), with the diff, the handles it leaves (dead or live per the handle rule),
the expected turn, "not recalled" for outputs already sent, and the timers and
open requests still pending, each with its Cancel. On Golem the targets are per
snapshot inside an invocation (S3, inherent).

## Expected

- The dialog per G-UI §4.7, and its undo through the toasts ticket.

## Plan

- Part of #187 (the umbrella).
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #205 (History, turn detail, links to a turn, export and
  import), #244 (rewind an actor to turn N), #196 (toasts, undo and
  notifications), #216 (Cancel, interrupt and restart), #247 (interrupt an
  invocation from outside).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  10, 11, 59.
- Map items: C25 (`research/console-functionality.md`).
- Guide sections: "Rewind dialog (§4.7)"; "4.7 Rewind (C25)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-35-dialog-rewind.png`,
  `web-127-rewind-done.png`, `web-132-bulk-rewind-marked.png`,
  `web-137-undo-result.png`, `web-182-chain-rewind-undo-48035.png`,
  `web-183-chain-edit-undo-paths.png`, `web-191-rewind-still-pending.png`,
  `web-208-staging-write-refused.png`, `web-219-rewind-stale.png`,
  `web-224-edit-retry-undo.png`, and 7 more in the map's trace for C25.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Walk tests, Golem's per-snapshot targets in a granted slot.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
