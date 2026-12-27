---
id: 230
title: "Console web: agent proposals reviewed in the operation's dialog (C33)"
state: open
kind: feature
area: [console-web, claude-agent]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

Every write the agent proposes opens the operation's own dialog ("Review"),
confirmed as the user's write and audited as "proposed by the agent"; the user
corrects it as they go. The map builds it at step 8.

## Expected

- Proposals per G-UI §8 for every write and job.

## Plan

- Part of #187 (the umbrella).
- Depends on: #228 (the read-only agent panel), #208 (the dialog frame,
  confirmation, refusals, stale guard and copy as command), #231 (agent
  guardrails, redaction and consent).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  8, 70.
- Map items: C33 (`research/console-functionality.md`).
- Guide sections: "8 Agent (C33, C34)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Recorded-model walk of the on-call flow and use case 70.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
