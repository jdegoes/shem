---
id: 224
title: "Console web: Audit (C36)"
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

Audit lists every write, the agent's too ("john, proposed by the agent"), with
the command and outcome, filterable, exportable, and with Undo on an edit or
rewind in any later session, guarded by its expected turn.

## Expected

- The screen per G-UI §5.5 from the job service's copy, and Shem's record once
  S11 exists.

## Plan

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

- Walk tests; undo after the console restarted.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
