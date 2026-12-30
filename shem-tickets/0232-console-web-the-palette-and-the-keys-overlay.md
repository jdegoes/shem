---
id: 232
title: "Console web: the palette and the keys overlay (C38, C39)"
state: open
kind: feature
area: [console-web, console]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

`Ctrl-K`/`Cmd-K` and `:` open the palette: actions (on the selection too),
views, actors by key, `>` agent prompts, saved investigations, fuzzy. One key
table serves both hosts, host-only keys marked; `?` shows it.

## Expected

- The palette and overlay from core's key table.
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #374.

## Plan

- After #189; needs #195 and #190. Step 2 of the map's "Order to build" (C38,
  C39).
- Degraded state: An action the connection cannot do is listed disabled with its
  reason.
- Terminal counterpart: #374 (and #340, keys and focus).
- Part of #187 (the umbrella).
- Depends on: #195 (the frame), #190 (domain Schemas, the Shem client, commands,
  queries and the copy catalogue).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  5, 48, 67.
- Map items: C38, C39 (`research/console-functionality.md`).
- Guide sections: "Palette and keys (§9)"; "Keys"; "9 Palette (C38)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `palette.test.ts` (Story: fuzzy matches over actions,
  views, actors by key, `>` agent prompts and saved investigations; an action
  the connection cannot do listed disabled with its reason; pure, over the
  core's key table: every action has a palette entry and a key, host-only keys
  marked; `Story.check` over generated key tables and remaps: no key writes on
  its own (a short budget under `npm test`, the full one under `npm run
  properties`)).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `palette.test.ts`: actors by key resolve against the throwaway
  app; an action run from the palette makes the same request as its key, and
  with writes off makes none.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `palette.walk.ts`: every action from the palette and from its
  key, a disabled action's reason, and `?`'s overlay. Use cases 5, 48 and 67 run
  end to end in #269; the keys overlay is a parity scenario in #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
