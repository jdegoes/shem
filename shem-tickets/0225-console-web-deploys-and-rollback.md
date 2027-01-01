---
id: 225
title: "Console web: Deploys and rollback (C20)"
state: closed
kind: feature
area: [console-web]
assignee: console-web-deploys
created: 2026-12-27
updated: 2026-12-31
decisions: [514, 784, 915, 916, 1140, 1141, 1142]
resolution: fixed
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

The rollback itself (its preview, What-if, the typed version on
production, the dialog and the landing) moved to ticket 428, which needs
the dialog frame (#208), Retry (#209) and What-if (#214) (decision 1140).
This ticket builds the screen and offers no rollback yet.

- **Unit** (`test/unit/`): `deploys.test.ts` (Story: versions newest first; the
  rollback note from the provider traits (decision 1142: the
  capability map has no entry for it until #429); SQLite and memory show "no
  deployments"; without S9 and S17 the revision and changed handlers are
  marked unknown; no key on the screen writes: its single letters send no
  write, per ticket 340's rule; on a read-only connection the screen sends
  nothing but GETs, per decision 985). Over fake versions, since no
  connection serves any until #429: the list newest first, fakes given
  out of order among them; a version's detail with its handlers, the
  actors it cannot read and its defects marked unknown; the rollback
  note per provider, never an action; and a long list (50 versions or
  more) with the cursor at both ends and the last one's detail.
- **Web view Story** (`test/unit/`, the web view's Story over the same
  fakes): newest first, a version's detail open, the rollback note, and
  the long list.
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `deploys.test.ts`: the screen's "no deployments" answer matches
  SQLite's, and rollback is not offered.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `deploys.walk.ts`: the list and "no deployments" on
  SQLite; every request it records is a GET; and an `it.todo`, "a
  version's detail over a served deployment list: lands with #429".
  Use cases 4, 19 and 36 run end to end in #269, with ticket 428.
- Lands with #250 and #258: `describe("revision")` in `deploys.test.ts`.
- Lands with #429 (Shem serving deployments over HTTP; until then a
  Cloudflare or Golem connection shows "not served yet" with the
  command, decision 1141): under `npm run properties`, a Cloudflare
  connection whose Worker has two deployments (shem-cloudflare's
  harness and its Wrangler stub; a local Miniflare keeps none): the
  list shows both, newest first, with the rollback note; and in
  `deploys.walk.ts`, a version's detail opened from that list.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: rollback split out to ticket 428 (decision 1140);
  assigned to the console-web-deploys branch, with decisions 1140 to
  1149.
- 2026-12-31: Shem serves no deployments route, so the screen says
  "no deployments" only where there is no history and "not served
  yet" with the command elsewhere (decision 1141); the Miniflare
  two-deployments case lands with #429.
- 2026-12-31: what each provider keeps is a `deploys` row of decision
  984's traits, not a capability-map entry (decision 1142). Its values
  live in the leaf `src/core/keeping.ts`, which `TRAITS` takes in,
  because of an import cycle: `commands.ts` (loaded by `dialogs.ts`)
  reading them from `cost.ts` pulled in `live.ts`, which imports
  `dialogs.ts` while it is still loading, so `live.ts`'s `LiveWrite`
  met `Write` undefined and the module failed to load. The leaf imports
  only copy, so copy as command reads it with no cycle.
- 2026-12-31: the tiers, by decision 1126. The change since main
  (`git diff --name-only cf907b4f9 HEAD`) reaches `src/core` (commands,
  console, copy, cost, deploys, frame, keeping, keys, routes, screen
  and services), so everything runs: npm test, then `npm run
  properties`.
  - **First full run** (on main 385c3439a): build, unit and
    integration passed; web failed in three walks, all this ticket's
    own. `deploys.walk.ts` pressed Escape between the write letters,
    and Escape is Deploys' back. `frame.walk.ts` and `reach.walk.ts`
    did not know the new sidebar entry and screen. The walks were
    fixed, the three files rerun (17 passed, 1 todo), and the web tier
    rerun once (exit 0).
  - **On main cf907b4f9** (ticket 463, with 208, 345, 449, 450 and 451,
    which also changed `src/core`, so the earlier passes no longer
    stood): ticket 451's status-line laws gained a Deploys row on both
    fronts, and the terminal's Deploys frames were redrawn with Bun.
    `node test/run.mjs --changed origin/main` chose unit, integration,
    web, tui and parity (no acceptance test reaches the change) and
    exited 0: unit 521 passed; integration 149 passed, 7 skipped, 19
    todo; web 97 passed, 1 skipped, 2 todo; tui and parity passed.
    `--properties --changed origin/main` chose every tier and exited 0:
    unit (full budgets) 706 passed; web timing; Firefox and WebKit 97
    passed each; tui timing; integration (full) 182 passed; golem
    actor detail; and web on Cluster, 3 passed. Closed. The revision
    block lands with #258 and the served deployments with #429, both
    named there.
