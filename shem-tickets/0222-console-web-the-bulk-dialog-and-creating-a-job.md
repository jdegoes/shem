---
id: 222
title: "Console web: the bulk dialog and creating a job (C29)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [746, 747, 777, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Bulk actions over marked rows or a query become jobs: a frozen target, a canary
first, the typed count, the pace the job states, who to notify, a gate ("when a
new version is deployed": the running revision on memory, SQLite and Cluster,
the deploy's move on Golem, 100% of traffic on Cloudflare), drift refused, one
job per target (decision 747), and a rerun of the same command answered with the
first job or refused until `--again` (decision 777). Without the job service the
dialog says "This job will pause until the job service runs".

## Expected

- The dialog per G-UI §5.4 for every bulk action (retry, cancel, rewind, patch,
  fork, hold, resume, resend).
- An empty bulk and a bulk retry leave out rows that never failed (decision 746,
  `web-194`, `web-211`).
- A browser or backend dropped during Create job finds the job made, never a
  second (use case 57's web half).
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #366.

## Plan

- After #189; needs #208, #200 and #266. Step 7 of the map's "Order to build",
  last of the writes (C29): it comes after the one-actor writes it bulks (#209
  to #212, #216, #217, #219 and #218's export), which do not wait for it. Each
  action's `describe` block in this ticket's files lands once that action's
  ticket and this one both have; an action whose ticket has not landed, or
  whose Shem capability the connection lacks, is left out of the dialog with
  its reason.
- Degraded state: Without the job service the dialog says "This job will pause
  until the job service runs", the marked degraded state; an action whose Shem
  capability is missing is left out of the dialog with its reason.
- Terminal counterpart: #366.
- Part of #187 (the umbrella).
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #200 (the Actors list, saved views and the cost notice),
  #266 (the job service, `shem console serve`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  7, 14, 40, 41.
- Map items: C29 (`research/console-functionality.md`).
- Guide sections: "Bulk and job dialog (§5.4)"; "5.4 Jobs (C29, C42)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-12-actors-marked.png`,
  `web-52-dialog-bulk.png`, `web-58-jobs.png`, `web-59-job-waiting.png`,
  `web-60-job-no-service.png`, `web-61-job-canary.png`,
  `web-62-job-running.png`, `web-63-job-done.png`,
  `web-64-job-ran-not-retried.png`, `web-106-apply-edits-then-retry.png`, and 47
  more in the map's trace for C29.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

This ticket owns `test/unit/bulk.test.ts`, `test/integration/bulk.test.ts` and
`test/system/web/bulk.walk.ts`; the one-actor tickets add their action's
`describe` block to them.

- **Unit** (`test/unit/`): `bulk.test.ts` (Story: a frozen target, a canary
  first, the typed count, the pace, the gate per provider, drift refused, one
  job per target (decision 747); an empty bulk and a bulk retry leave out rows
  that never failed (decision 746); without the job service "This job will
  pause until the job service runs"; an action not served left out with its
  reason; the printed job command shell-quotes the query; `Story.check` over
  generated targets: the count typed always equals the frozen target's
  (a short budget under `npm test`, the full one under `npm run properties`)).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `bulk.test.ts`: with a job service, Create job makes one job; a
  rerun of the same command within W is answered with the first job and after W
  refused until `--again` (decision 777); a backend dropped during Create job
  finds the job made, never a second; without a job service the job is written
  and waits, said so.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `bulk.walk.ts`: bulk cancel over marked rows and over a query
  (today's routes), the typed count, drift refused. Use cases 7, 14, 40 and 41
  run end to end in #269; the bulk dialog's rows are a parity scenario in #334.
- Lands with each one-actor write: `describe("retry")` (#209), `"rewind"`
  (#210), `"fork"` (#211), `"bulk patch"` (#212), `"hold"` and `"resume"`
  (#217), `"export"` (#218), `"resend"` (#219), in each of the three files.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
