---
id: 230
title: "Console web: agent proposals reviewed in the operation's dialog (C33)"
state: open
kind: feature
area: [console-web, claude-agent]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Every write the agent proposes opens the operation's own dialog ("Review"),
confirmed as the user's write and audited as "proposed by the agent"; the user
corrects it as they go. The map builds it at step 8.

## Expected

- Proposals per G-UI §8 for every write and job.
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #373.

## Plan

- After #189; needs #228, #208 and #231. Step 8 of the map's "Order to build"
  (proposals).
- Degraded state: A proposal for a write whose Shem capability is missing opens
  its dialog with the write disabled and its reason.
- Terminal counterpart: #373.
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

- **Unit** (`test/unit/`): `proposals.test.ts` (Story with a recorded model:
  every write and job proposed opens the operation's own dialog (Review),
  confirmed as the user's write; a correction mid-answer reshapes the proposal;
  a proposal for a write the connection cannot do opens with the write disabled
  and its reason; no proposal writes before the dialog's own confirmation).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `proposals.test.ts`: a recorded model over the throwaway app; a
  confirmed proposal lands in Shem and is audited as "proposed by the agent"; a
  dismissed one writes nothing; a proposal's write sent straight to the backend
  without the dialog's confirmation is refused.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `proposals.walk.ts`: the on-call flow and use case 70 with a
  recorded model, and a proposal for an unserved write. Use cases 8 and 70 run
  end to end in #269.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
