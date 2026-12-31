---
id: 198
title: "Console web: Overview (C4)"
state: blocked
kind: feature
area: [console-web]
assignee: console-web-frame
created: 2026-12-27
updated: 2026-12-31
decisions: [784, 915, 916, 1020, 1021]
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

## Log

- 2026-12-30: Built (decision 1020). The core is `src/core/overview.ts`
  (Logic, the `RestartApplication` Command, the cards as data); the web
  view is `WebOverview` in `src/web/views.ts`; the client gains
  `restart()`, and the backend forwards the `shem-restart` header.
- 2026-12-30: Degraded, each tested in that state: status is "not
  served" (#250); the check cards are absent, and the Checks card says
  so (#277); the version card is "not served" (#258); recent defects
  are only those heard since Overview opened (no journal, #240). Gains
  are `it.todo` in `describe("status")` and `describe("check cards")`.
- 2026-12-30: Recent defects list calls ended `interrupted` as well as
  `defect`: Shem ends a crashed call interrupted (decision 636), and its
  events say nothing more, so a cancelled call is listed too, by its end
  word. A cause on the end wire (#249) would tell them apart.
- 2026-12-30: Not run: the `npm run properties` check on a throwaway
  Golem server through `code/shem-golem`'s harness. This build ran
  under a rule of no Golem server, so Golem's 501 with `instead` is
  played by the capability stub's `shem-golem-past-cap` table, whose
  answer is shem-golem's own (`tooMany("actors")`, 10 000 agents). That
  check is left for a run where a Golem server may be started.
- 2026-12-30: The terminal's Overview is #344's; until then the TUI
  says so on `/overview`. Parity with #344 is #334's.
- 2026-12-31: reopened. A Done-when item was not run: the Golem-server
  check. It is now `test/golem/overview.test.ts`, run by `npm run golem`
  (`test/golem/run.mjs`) on a throwaway server of `code/shem-golem`'s
  harness (`scripts/golem-server.mjs --deploy`). The test makes 10 001
  counters through the router, checks `GET /counter` answers 501 with
  `instead`, then opens Overview on it. Run 1798694237 (unlocked,
  `SHEM_GOLEM_KEEP_LOG` set, its exit code captured directly) exited 1.
  After 500 to 1000 counters the server reached 127.9 of 128 GiB usable
  in about 100 s. Golem trapped the ephemeral routers' invocations with
  "Component trapped: Out of memory", and a counter's request got 502
  `INTERNAL_AGENT_EXECUTION_FAILED` (G60, ticket 109, on top of G58's
  idle agents, ticket 106). Evidence:
  `code/shem-golem/evidence/console-overview/` (`run-1798694237.txt.gz`,
  `server-1798694237.log.gz`, `server-oom-lines-1798694237.log.gz`,
  `rss-1798694237.log.gz`).
- 2026-12-31: blocked on tickets 106 and 109 (decision 1021). The check
  is expected to fail until both are fixed, so it is not a tier of `npm
  run properties`. `npm run golem` refuses to start without
  `SHEM_CONSOLE_GOLEM_OK=1` (exit 3). While it runs, it stops the
  server and everything under it, by PID, once their RSS passes
  `SHEM_CONSOLE_GOLEM_RSS_GB` (32 by default), and exits 4. A unit test
  covers the refusal (`test/unit/test-scripts.test.ts`), and a planted
  load covers the guard (`test/integration/golem-guard.test.ts`). The
  integration tier keeps the stub's coverage of the 501. Nothing stubs
  Golem in this check.
- 2026-12-31: merged with #339's terminal frame. The TUI's Overview line
  is inside the list panel, and Overview shows no keys of the hidden
  list.
