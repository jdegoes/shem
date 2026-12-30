---
id: 210
title: "Console web: the Rewind dialog (C25)"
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

Rewind sets the root state to its state after turn N as a new turn (history
kept), with the diff, the handles it leaves (dead or live per the handle rule),
the expected turn, "not recalled" for outputs already sent, and the timers and
open requests still pending, each with its Cancel. On Golem the targets are per
snapshot inside an invocation (S3, inherent).

## Expected

- The dialog per G-UI §4.7, and its undo through the toasts ticket.
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #208, #205, #196 and #216; needs #244 (S3). Rewind is that write (C25
  "rests on S1, S3"), so the dialog ships only with it. Step 7 of the map's
  "Order to build".
- Degraded state (marked on screen): on a connection whose Shem does not serve
  S3 (#331's capability stub), Rewind shows disabled with the reason. Until
  #247 (S6, a gain) lands, a rewind that would drop a live handle is refused
  with "interrupt them first" shown disabled with its reason.
- Part of #187 (the umbrella). Terminal counterpart: #354.
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #205 (History, turn detail, links to a turn, export and
  import), #244 (rewind an actor to turn N), #196 (toasts, undo and
  notifications), #216 (Cancel, interrupt and restart).
- Gains with (works without, and adds what each brings when it lands): #247
  (interrupt an invocation from outside: "interrupt them first").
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

- **Unit:** `test/unit/rewind.test.ts`: Story tests of the diff, the handles
  left dead or live, the expected turn, "not recalled" outputs and the pending
  timers and requests with their Cancel; undo through #196; S3 not served:
  disabled with its reason; without S6, "interrupt them first" disabled with
  its reason.
- **Integration:** `test/integration/rewind.test.ts`: the real Shem client
  through the core and the web backend, against #331's throwaway `shem dev`
  SQLite app with the sample shop, rewinding to turn N makes a new turn whose
  state equals turn N's and keeps history, and the stale guard refuses a rewind
  after the turn moved; on #331's capability stub
  (`test/fixture/capability-stub.ts`) without S3, Rewind is disabled and no
  route is called. Golem's per-snapshot targets run under `npm run properties`,
  on a throwaway Golem server that shem-golem's harness starts.
- **System:** `test/system/web/rewind.walk.ts`: Playwright over the real `shem
  console --web`, keyboard only: rewind, the stale guard, undo with `u`, the
  disabled state on the stub connection. Use cases 10, 11 and 59 are run end to
  end by #269; parity with #354 by #334.
- Lands with #247: `describe("interrupt them first")` in `rewind.test.ts`.
- Bulk rewind lands with #222, as `describe("rewind")` in #222's files.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
