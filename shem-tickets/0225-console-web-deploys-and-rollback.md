---
id: 225
title: "Console web: Deploys and rollback (C20)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [514, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Deploys lists versions newest first with their revision and the handlers that
changed (S17), and reaches it from State's "Deploy a transform". Rollback, where
the provider has deployments (Cloudflare, code only; Golem, decision 514), first
shows the actors the older code cannot read, What-if of sample inputs on it, and
on Golem a sampled preview; production asks for the typed version. SQLite and
memory have no deployments (inherent).

## Expected

- The screen, a version's detail and the rollback dialog per G-UI §6, the
  rollback note from the capability map.
- The rollback preview loads the older version's module, built from that
  version's commit, through the backend (C20), in a child process that holds
  neither the connection's token nor the model's key.
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #369.

## Plan

- After #189; needs #195. Step 2 of the map's "Order to build" for the screen;
  rollback, a write, after #208, #209 and #214.
- Degraded state: SQLite and memory have no deployments (inherent), shown as
  such; until #250 and #258 (blocked) land, the revision and the handlers that
  changed show the marked degraded state.
- Terminal counterpart: #369.
- Part of #187 (the umbrella).
- Depends on: #195 (the frame).
- Gains with (works without, and adds what each brings when it lands): #208 (the
  dialog frame, confirmation, refusals, stale guard and copy as command), #209
  (the Retry dialog), #240 (a turn journal on `shem dev`), #250 (actor status,
  with the code revision), #258 (serve each actor's code revision), #214
  (What-if and the reach).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  4, 19, 36.
- Map items: C20 (`research/console-functionality.md`).
- Guide sections: "Deploys (§6)"; "6 Deploys (C20)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-69-deploys.png`,
  `web-70-deploy-v14.png`, `web-95-staging-rollback.png`,
  `web-247-deploys-golem.png`, `web-248-deploys-cluster.png`,
  `web-249-deploys-local.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `deploys.test.ts` (Story: versions newest first; the
  rollback note from the capability map; production asks for the typed
  version; SQLite and memory show "no deployments"; without S9 and S17 the
  revision and changed handlers are marked unknown).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `deploys.test.ts`: the screen's "no deployments" answer matches
  SQLite's, and rollback is not offered; `rollback-sandbox.test.ts`: the older
  module's child process (read from the test: its environment and argv) holds
  neither the token nor the model's key. Under `npm run properties`, on a
  throwaway Cloudflare local server (Miniflare, shem-cloudflare's harness) with
  two deployments: the preview loads the older module and lists the actors it
  cannot read, What-if of sample inputs runs on it, and a rollback lands;
  Golem's sampled preview on a throwaway Golem server that shem-golem's harness
  starts.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `deploys.walk.ts`: the list, a version's detail and "no
  deployments" on SQLite; under `npm run properties` the rollback dialog on the
  Cloudflare local server. Use cases 4, 19 and 36 run end to end in #269.
- Lands with #250 and #258: `describe("revision")` in `deploys.test.ts`.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
