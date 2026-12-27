---
id: 215
title: "Console web: the Invoke dialog and New actor (C23)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784, 817]
resolution: null
closed_by: null
---

## Problem

Invoke calls a method from a form drawn from the method's argument and key
Schemas, with a key: call, trigger, submit, or schedule `--at`; it follows a
streamed answer; on a fork it is "live". New actor is get-or-create by key
("o-48213 exists: this calls it, it does not create one", decision 817). A held
actor queues it as a trigger.

## Expected

- The dialog per G-UI §4.12, printing `shem call` and the MCP tools.

## Plan

- Part of #187 (the umbrella).
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #214 (What-if and the reach).
- Gains with (works without, and adds what each brings when it lands): #248
  (serve an implementation's state Schema), #254 (hold and resume an actor).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  20, 23.
- Map items: C23 (`research/console-functionality.md`).
- Guide sections: "Invoke dialog (§4.12)"; "4.12 Invoke (C23)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-46-dialog-invoke.png`,
  `web-102-fork-resume.png`, `web-151-invoke-while-held.png`,
  `web-152-invoke-held-fork.png`, `web-154-bulk-all-invoke.png`,
  `web-165-invoke-pick-method.png`, `web-166-invoke-queued-held.png`,
  `web-168-resume-queued-result.png`, `web-169-invoke-cancel-result.png`,
  `web-176-chain-held-edit-waiting.png`, and 5 more in the map's trace for C23.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Walk tests for each kind and New actor on an existing key.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
