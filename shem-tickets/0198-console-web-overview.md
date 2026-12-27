---
id: 198
title: "Console web: Overview (C4)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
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

## Plan

- Part of #187 (the umbrella).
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

- Walk tests open each card on each connection, and the empty case.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
