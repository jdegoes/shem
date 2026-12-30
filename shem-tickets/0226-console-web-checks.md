---
id: 226
title: "Console web: Checks (C21)"
state: open
kind: feature
area: [console-web, console]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [509, 512, 747, 784, 818, 915, 916]
resolution: null
closed_by: null
---

## Problem

Checks are named rules with a severity, a count, matches and fixes (Explain; a
job; What-if and Edit for a request defect; a proposed hold after N failures in
a row), their bounds changed or turned off, their definitions shared through the
project file. On Golem and Cloudflare they refresh by hand or on a capped
interval and say when they last ran (C11). Round 30 found the mock offering a
job on a connection with none, and story values on an empty match.

## Expected

- The screen and a check's page per G-UI §7, fixes per connection, the empty
  state.
- One job per target (decision 747): a fix whose targets a job holds reads "Open
  j-0043".
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #370.

## Plan

- After #189; needs #195, #199, #200 and #277. Step 6 of the map's "Order to
  build" (diagnosis, C21).
- Degraded state: A fix whose capability the connection lacks is not offered
  (round 30); on Golem and Cloudflare checks refresh by hand or on a capped
  interval and say when they last ran (C11).
- Terminal counterpart: #370.
- Part of #187 (the umbrella).
- Depends on: #195 (the frame), #199 (the query language), #200 (the Actors
  list, saved views and the cost notice), #277 (the checks engine).
- Gains with (works without, and adds what each brings when it lands): #222 (the
  bulk dialog and creating a job), #250 (actor status, with the code revision),
  #240 (a turn journal on `shem dev`), #258 (serve each actor's code revision),
  #229 (Explain), #201 (aggregates and defects by cause).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  61, 74.
- Map items: C21 (`research/console-functionality.md`).
- Guide sections: "Checks (§7)"; "7 Checks (C21, C22)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-71-checks.png`,
  `web-72-check-defect.png`, `web-107-calls-resend-gone.png`,
  `web-116-after-fix-overview.png`, `web-120-oncall-start.png`,
  `web-196-checks-unanswered.png`, `web-266-defects-by-cause.png`,
  `web-294-check-fix-open-job.png`, `web-305-check-fix-job-cluster.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

This ticket owns `test/unit/checks.test.ts`, `test/integration/checks.test.ts`
and `test/system/web/checks.walk.ts`; the checks engine (#277) tests on #330's
harness.

- **Unit** (`test/unit/`): `checks.test.ts` (Story: matches, none (no story
  values on an empty match), fixes per connection (a fix whose capability the
  connection lacks not offered), "Open j-0043" for a fix whose targets a job
  holds (decision 747); bounds changed and turned off; on Golem and Cloudflare
  a refresh by hand or on a capped interval, saying when it last ran).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `checks.test.ts`: with the sample shop's incident, the defect
  check counts the 23 defects `shem actors` shows; its job fix creates one job;
  on #331's capability stub (`test/fixture/capability-stub.ts`) playing Golem,
  no automatic scan runs (requests counted) and Refresh runs one.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `checks.walk.ts`: matches, none, a fix, and the manual refresh
  on the stub. Under `npm run properties`, Golem's manual refresh on a throwaway
  Golem server that shem-golem's harness starts. Use cases 61 and 74 run end to
  end in #269; a check's count is a parity scenario in #334.
- Lands with #227: `describe("export status")` in `checks.test.ts`.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
