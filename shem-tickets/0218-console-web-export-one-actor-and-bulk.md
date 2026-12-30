---
id: 218
title: "Console web: Export, one actor and bulk"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

`E` and the actor's More › Export write an actor's state or history as a file;
bulk Export does so over marked rows or a query (C29).

## Expected

- Export per G-UI, one actor now and bulk with #222.
- A file name derived from an actor's key never leaves the chosen folder (`../`,
  an absolute path, a NUL or a separator in a key is encoded).
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #362.

## Plan

- After #189; needs #208 and #203. One actor's state export is read-only over
  today's routes (step 2 of the map's "Order to build"); history export needs
  #240; bulk export comes with C29 (step 7, after #222).
- Degraded state: Where the provider keeps no history (no journal, #241
  blocked), history export is shown unsupported with its reason.
- Terminal counterpart: #362.
- Part of #187 (the umbrella).
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #203 (the State tab, the scrubber and diffs).
- Map items: C29 (`research/console-functionality.md`).
- Guide sections: "4 Actor detail (C12)"; "Bulk and job dialog (§5.4)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `export.test.ts` (pure: an actor's state and history
  encoded to the file format and decoded back; `Story.check` over generated
  states (a short budget under `npm test`, the full one under `npm run
  properties`); the file name from generated keys holding `../`, `/`, `\`, a NUL
  and an absolute path stays inside the folder; history export shown
  unsupported, with its reason, where no journal is served).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `export.test.ts`: one actor's state export writes a file that
  matches `shem inspect`; a key crafted with `../` writes inside the chosen
  folder; on #331's capability stub (`test/fixture/capability-stub.ts`) without
  a journal, history export calls no route.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `export.walk.ts`: `E` and More › Export on one actor; the file
  written matches the actor's state; history export's unsupported note.
- Lands with #240: `describe("history")` in `export.test.ts` (an actor's
  journal exported). Bulk export lands with #222, as `describe("export")` in
  #222's files.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
