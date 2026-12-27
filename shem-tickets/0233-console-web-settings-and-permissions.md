---
id: 233
title: "Console web: Settings and permissions (C35, C3)"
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

Settings holds, in G-UI §10's order: Connections (writes off by default, on per
connection), Agent (model, guardrails, consent), Redaction, Checks (the
stuck-receipt bound, the requeue cap, the job gate's wait), Check export, Keys
(remap, single-key shortcuts off, WCAG 2.1.4) and Display (stale time, theme,
reduced motion, What-if's manual mode), with the project file's shared settings
marked. Roles come from S11.

## Expected

- Settings per G-UI §10; writes off disables every write with "Writes are off
  for this connection" and a link here.

## Plan

- Part of #187 (the umbrella).
- Depends on: #195 (the frame), #197 (Connect, connections, the capability map
  and the project file).
- Gains with (works without, and adds what each brings when it lands): #252
  (roles on verifiers, and an audit record of every write).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  31, 69.
- Map items: C35, C3 (`research/console-functionality.md`).
- Guide sections: "Settings (§10)"; "10 Settings"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- A test proves no write route is called while writes are off; a remapped key
  drives a flow.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
