---
id: 198
title: "Console web: Overview (C4)"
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

Overview shows actor counts by type and status, the firing checks as cards (`✗
23 defect` with Explain), the recent defects and the version card. On `shem
serve` and `dev` it offers Restart (C31, `web-09`). `viewOverview`,
`healthyPanels` and `overviewStaging` are the reference; round 30 found staging
showing production's values when nothing matched.

## Expected

- Overview from today's `actors` counts, gaining status from S9 and check cards
  from the checks ticket; each card fails alone; an empty or unsupported
  provider says so (Golem past 10 000 agents answers 501 with `instead`).
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #195. Step 2 of the map's "Order to build".
- Degraded state (marked on screen): without #250 the counts come from today's
  `actors` and status shows as "not served"; without #277 the check cards are
  absent and marked so.
- Part of #187 (the umbrella). Terminal counterpart: #344.
- Depends on: #195 (the frame).
- Gains with (works without, and adds what each brings when it lands): #250
  (actor status, with the code revision), #226 (Checks), #240 (a turn journal on
  `shem dev`), #249 (richer events), #258 (serve each actor's code revision),
  #277 (the checks engine).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  2, 48.
- Map items: C4 (`research/console-functionality.md`).
- Guide sections: "Overview (§2)"; "2 Overview (C4)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-06-overview.png`,
  `web-07-overview-loading.png`, `web-08-overview-empty.png`,
  `web-09-overview-local-restart.png`, `web-89-staging-overview.png`,
  `web-115-golem-overview.png`, `web-116-after-fix-overview.png`,
  `web-120-oncall-start.png`, `web-130-cluster-overview.png`,
  `web-281-overview-card-query.png`, and 1 more in the map's trace for C4.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/overview.test.ts`: Story tests of the cards from
  counts, checks and the version, each card failing alone; staging never shows
  another connection's values when nothing matched.
- **Integration:** `test/integration/overview.test.ts`, through the real Shem
  client and the web backend against #331's throwaway `shem dev` SQLite app with
  the sample shop: counts, recent defects and the version card match `shem
  actors`; Restart is offered on `shem dev` (C31); Golem's 501 with `instead`
  past 10 000 agents, played by #331's capability stub (and under `npm run
  properties` on a throwaway Golem server the test starts through
  `code/shem-golem`'s harness). Degraded: status reads "not served" and the
  check cards are absent and marked so. Gains: `describe("status")` lands with
  #250, and `describe("check cards")` with #277.
- **System:** `test/system/web/overview.walk.ts`: Playwright opens each card on
  each connection, the empty case, the loading case and the degraded marks. Use
  cases 2 and 48 are run end to end by #269; parity with #344 by #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
