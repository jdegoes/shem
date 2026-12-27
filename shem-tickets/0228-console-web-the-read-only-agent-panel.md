---
id: 228
title: "Console web: the read-only agent panel (C33)"
state: open
kind: feature
area: [console-web, console, claude-agent]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

The agent panel (`a`, docked right) answers questions with query cards ("show me
all failed actors" → `status:defect,unreadable`), shows its tool trace, cites
only actors a tool returned (others as unverified text), refuses a question
about another connection and offers Switch, can be steered while it answers,
times out at 30 s, shows its token spend, and keeps investigations to resume or
share as a link or file. Not configured, it shows the setup form. The map builds
it at step 4.

## Expected

- The panel per G-UI §8 for reads, its tools the console's read commands.
- Answers built before the user's later edits are marked "from before your
  edits".

## Plan

- Part of #187 (the umbrella).
- Depends on: #195 (the frame), #191 (`shem console --web`, the local server the
  browser talks to), #190 (domain Schemas, the Shem client, commands, queries
  and the copy catalogue), #199 (the query language), #231 (agent guardrails,
  redaction and consent).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  6, 39, 53, 63.
- Map items: C33 (`research/console-functionality.md`).
- Guide sections: "Agent panel (§8)"; "8 Agent (C33, C34)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Tests with a recorded model for each behaviour named.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
