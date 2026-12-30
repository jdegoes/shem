---
id: 231
title: "Console: agent guardrails, redaction and consent (C34)"
state: open
kind: feature
area: [console, claude-agent, console-tui]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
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

- C34 per the map, enforced in the backend (and the terminal's process), never
  only in a view: a request that skips the UI meets the same policy.
- The agent's tools are the console's read commands and What-if; a write is
  only ever a proposal (#230), so the tool set holds no write tool and a
  model's call to one is rejected.
- Redaction covers every place a value can leave or be kept: model requests,
  saved and shared investigations, the audit record, the tool trace, logs,
  exports and printed commands.
- The agent is off by default on a production connection.
- Built in the host-free core (`src/core/`, no `effect/ui/html` or
  `@effect/ui-opentui` import), in the agent session both hosts run: the web
  backend enforces it (#191), and the terminal's own process does (#336); the
  TUI's consent prompts are in #371.

## Plan

- After #189; needs #190, #191 and #192. Step 4 of the map's "Order to build"
  (with the read-only agent).
- Used by both hosts; it has no terminal counterpart of its own.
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

- **Unit** (`test/unit/`): `agent-guardrails.test.ts` (Story: Allow, Ask, Deny
  per action, writes only Ask or Deny; a proposal built from state or
  transcripts always asks ("built from untrusted text"); off by default on
  production; pure: the tool set the session builds holds no write tool;
  `Story.check` over generated states with redacted paths: no redacted value
  appears in any model request, saved investigation, tool trace entry, audit
  record, log line, export or printed command (a short budget under `npm test`,
  the full one under `npm run properties`)).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `agent-guardrails.test.ts`: with a recording model proxy,
  redaction reaches the proxy, nothing leaves before consent, an injected
  instruction in state is refused, a costly scan asks inline, the agent's tool
  calls are audited; a recorded model that calls a write tool (`retry`, `edit`)
  is rejected and nothing reaches Shem; a direct request to the backend's agent
  API under Deny, or before consent, is refused (403) and nothing reaches the
  model; a shared investigation, the audit copy, the backend's log file and an
  export read back from disk hold no redacted value; on a production-marked
  connection the agent answers nothing until switched on.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `agent-guardrails.walk.ts`: consent, an injected instruction
  refused, a costly scan asked, the agent off on production; the terminal's in
  #371. Use cases 31, 54 and 60 run end to end in #269.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
