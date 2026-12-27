---
id: 231
title: "Console: agent guardrails, redaction and consent (C34)"
state: open
kind: feature
area: [console, claude-agent]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

Per action, reads and What-if take Allow, Ask or Deny; writes Ask or Deny. State
and transcripts are untrusted, so a proposal built from them always asks ("built
from untrusted text"). Redaction covers chosen paths wherever the values appear,
and the panel's header names what was redacted. Data leaves only after consent
per connection, kept per user; the agent is off by default on production. A
costly scan asks inline (Allow, Refuse). The agent's own tool calls are audited.

## Expected

- C34 per the map, enforced in the backend.

## Plan

- Part of #187 (the umbrella).
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue), #191 (`shem console --web`, the local server the browser
  talks to), #192 (threat model and security of the backend, the browser and the
  agent).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  31, 54, 60.
- Map items: C34 (`research/console-functionality.md`).
- Guide sections: "8 Agent (C33, C34)"; "10 Settings"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Tests: redaction reaches the proxy, consent, an injected instruction refused,
  a costly scan asked.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
