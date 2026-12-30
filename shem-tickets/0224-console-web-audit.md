---
id: 224
title: "Console web: Audit (C36)"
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

Audit lists every write, the agent's too ("john, proposed by the agent"), with
the command and outcome, filterable, exportable, and with Undo on an edit or
rewind in any later session, guarded by its expected turn.

## Expected

- The screen per G-UI §5.5 from the job service's copy, and Shem's record once
  S11 exists.
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #368.

## Plan

- After #189; needs #195, #266, #196 and #210. Step 7 of the map's "Order to
  build" (C36).
- Degraded state: Until #252 (blocked) lands the screen shows the job service's
  copy, marked as the console's record, not Shem's: the marked degraded state.
- Terminal counterpart: #368.
- Part of #187 (the umbrella).
- Depends on: #195 (the frame), #266 (the job service, `shem console serve`),
  #196 (toasts, undo and notifications), #210 (the Rewind dialog).
- Gains with (works without, and adds what each brings when it lands): #252
  (roles on verifiers, and an audit record of every write).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  30, 52, 64.
- Map items: C36 (`research/console-functionality.md`).
- Guide sections: "Audit (§5.5)"; "5.5 Audit (C36)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-68-audit.png`,
  `web-241-audit-staging-session.png`, `web-296-audit-undo.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `audit.test.ts` (Story: every write listed with its
  command and outcome, the agent's as "john, proposed by the agent"; filter and
  export; Undo guarded by its expected turn; without S11 the list is marked as
  the console's record, not Shem's).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `audit.test.ts`: with a job service, each write the test makes
  (an invoke, a cancel, a rewind) leaves one record in the job service's copy,
  marked as the console's; Undo of a rewind after the console restarted restores
  the state, and is refused when the turn has moved.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `audit.walk.ts`: filter, export, the console's-record mark,
  and undo after the console restarted. Use cases 30, 52 and 64 run end to end
  in #269.
- Lands with #252: `describe("Shem's record")` in `audit.test.ts` (Shem's audit
  record read and matched with the copy).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
