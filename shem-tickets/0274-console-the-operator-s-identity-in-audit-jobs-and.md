---
id: 274
title: "Console: the operator's identity in audit, jobs and answers"
state: open
kind: feature
area: [console, http]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

"john", "Already done by john at 10:44:12" and "john, proposed by the agent"
need a name for the operator; S11 gives only a role, and nothing says where the
name comes from.

## Expected

- A decided source of identity (the verifier's subject where S11 gives one,
  otherwise the OS user or a configured name), recorded with every write, job
  and audit entry and shown in the user menu.

## Plan

- Part of #187 (the umbrella).
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue), #191 (`shem console --web`, the local server the browser
  talks to).
- Gains with (works without, and adds what each brings when it lands): #252
  (roles on verifiers, and an audit record of every write).
- Map items: C35, C36 (`research/console-functionality.md`).
- Guide sections: "5.5 Audit (C36)"; "The frame"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Tests: two users' writes audited apart; a rerun answer names who made the
  first.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
