---
id: 213
title: "Console web: the Repair dialog (C27)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [770, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Repair, the fallback to "Deploy a transform", is the one console write that is
not a turn: it swaps an unreadable actor's snapshot for a node re-encoded with
the current Schemas, byte-exact against the stored one, always behind the typed
key, wherever state persists (decision 770).

## Expected

- The dialog per G-UI §4.10.
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #208 and #203; needs #243 (S2r). Repair is that write (C27 "rests on
  S2r"), so the dialog ships only with it. Step 7 of the map's "Order to
  build".
- Degraded state (marked on screen): memory has no repair (decision 770), and a
  connection whose Shem does not serve S2r (#331's capability stub) neither:
  there Repair shows disabled with the reason, and "Deploy a transform" stays
  the fix offered.
- Part of #187 (the umbrella). Terminal counterpart: #357.
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #203 (the State tab, the scrubber and diffs), #243 (repair
  an actor whose snapshot does not decode).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  13.
- Map items: C27 (`research/console-functionality.md`).
- Guide sections: "Repair dialog (§4.10)"; "4.10 Repair (C27)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-92-staging-unreadable.png`,
  `web-93-staging-repair.png`, `web-234-refused-expect-digest.png`,
  `web-237-refused-repaired.png`, `web-250-golem-repair.png`,
  `web-253-staging-after-repair.png`, `web-262-golem-job-repaired.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/repair.test.ts`: Story tests of the dialog, always
  behind the typed key, its refusals (`web-234`, `web-237`), and disabled with
  its reason on memory and without S2r.
- **Integration:** `test/integration/repair.test.ts`: the real Shem client
  through the core and the web backend, against #331's throwaway `shem dev`
  SQLite app with the sample shop, an actor made unreadable by a Schema change
  is repaired byte-exact, and a repair against changed stored bytes is refused;
  on #331's fixture under `shem dev --memory` Repair is disabled and no route is
  called.
- **System:** `test/system/web/repair.walk.ts`: Playwright over an actor made
  unreadable by a Schema change: open it, Repair, the typed key, the result;
  and the disabled state on memory. Use case 13 is run end to end by #269;
  parity with #357 by #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
