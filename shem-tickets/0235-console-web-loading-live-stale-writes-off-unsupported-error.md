---
id: 235
title: "Console web: loading, live, stale, writes-off, unsupported, error and empty states (C40)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915]
resolution: null
closed_by: null
---

## Problem

G-UI's "States every screen handles": loading skeletons that say what they wait
on (Cancel after 8 s), live and stale (gold after the stale time, saying when it
last updated), writes off, unsupported (never an empty table), errors per card
with Retry and Copy details, and empty states that say what fills them.

## Expected

- Every screen handles every state from shared components; a live list holds its
  cursor.
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #377.

## Plan

- After #189; needs #195. Step 2 of the map's "Order to build" (C40): every
  read-only screen uses it.
- Terminal counterpart: #377.
- Part of #187 (the umbrella).
- Depends on: #195 (the frame).
- Map items: C40 (`research/console-functionality.md`).
- Guide sections: "States every screen handles"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `states.test.ts` (Story over each shared state
  component: loading says what it waits on and offers Cancel after 8 s, stale
  turns gold after the stale time and says when it last updated, writes off,
  unsupported (never an empty table), error with Retry and Copy details, empty
  says what fills it; a live list holds its cursor).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `states.test.ts`: through the backend with fault injection
  (slow, dropped, refused, 501), each state is reached from a real answer.
- **System** (`test/system/web/`, Playwright over the real `shem console
  --web`): `states.walk.ts`: the walk forces each state on each screen through
  the backend's fault injection, keyboard only; each state is a parity scenario
  in #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
