---
id: 222
title: "Console web: the bulk dialog and creating a job (C29)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [746, 747, 777, 784]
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

## Plan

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

- Walk tests per action; a rerun within and after W.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
