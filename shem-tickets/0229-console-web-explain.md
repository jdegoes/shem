---
id: 229
title: "Console web: Explain (C22)"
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

Explain reads the history around a check or an attempt and explains it, citing
turns (`o-48213`'s 42✗), from Overview's cards, Checks and an attempt.

## Expected

- Explain per C22 from each entry point.
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #372.

## Plan

- After #189; needs #228 and #205. Step 6 of the map's "Order to build"
  (diagnosis, C22).
- Degraded state: Where the provider keeps no history (#241 blocked), Explain
  says what it could not read, the marked degraded state.
- Terminal counterpart: #372.
- Part of #187 (the umbrella).
- Depends on: #228 (the read-only agent panel), #205 (History, turn detail,
  links to a turn, export and import).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  1, 2.
- Map items: C22 (`research/console-functionality.md`).
- Guide sections: "7 Checks (C21, C22)"; "8 Agent (C33, C34)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `explain.test.ts` (Story with a recorded model: each
  entry point (Overview's cards, Checks, an attempt) asks with its context;
  cited turns link; with no history served, Explain says what it could not
  read).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `explain.test.ts`: a recorded model over the throwaway app's
  sample incident; every actor and turn it cites exists in what Shem serves; on
  #331's capability stub (`test/fixture/capability-stub.ts`) without a journal
  it names what it could not read and cites no turn.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `explain.walk.ts`: Explain from each entry point, with a
  recorded model, and the no-history note. Use cases 1 and 2 run end to end in
  #269.
- Lands with #240 and #241: `describe("history")` in `explain.test.ts` (turns
  cited from the journal, `o-48213`'s 42✗).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
