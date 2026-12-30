---
id: 228
title: "Console web: the read-only agent panel (C33)"
state: open
kind: feature
area: [console-web, console, claude-agent]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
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
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #371.

## Plan

- After #189; needs #195, #191, #190, #199 and #231. Step 4 of the map's "Order
  to build" (the read-only agent).
- Degraded state: "Show me all failed actors" needs C6 and S9; until #250
  (blocked) lands its query card shows the marked degraded state. Not
  configured, the panel shows the setup form.
- Terminal counterpart: #371.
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

- **Unit** (`test/unit/`): `agent-panel.test.ts` (Story with a recorded model:
  query cards, the tool trace, only actors a tool returned cited (others as
  unverified text), another connection refused with Switch, steering while it
  answers, the 30 s timeout over a test clock, token spend, "from before your
  edits", the setup form when not configured; without S9, "show me all failed
  actors" gives the card's degraded note).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `agent-panel.test.ts`: the agent session in the backend, a
  recorded model, its tools the console's read commands against the throwaway
  app (the tool set lists no write); every cited actor is one a tool returned
  from Shem; an investigation saved, resumed, and shared as a link and as a file
  that reopen it.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `agent-panel.walk.ts`: the setup form, ask, steer, time out,
  save, resume and share, with a recorded model. Use cases 6, 39, 53 and 63 run
  end to end in #269.
- Lands with #250: `describe("status query")` in `agent-panel.test.ts`.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
