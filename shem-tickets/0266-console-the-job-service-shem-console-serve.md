---
id: 266
title: "Console: the job service, `shem console serve` (C42)"
state: open
kind: feature
area: [console, provider-sqlite, console-tui]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [777, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Jobs need the console's own small Shem application, a `job` actor type on
SQLite, holding jobs, the audit copy, drafts and check exports. Each step's
message id derives from the job, the actor and the attempt or turn; a job
command run again is the same job (its id from the command's normal form:
action, connection, targets, method and argument, expectations, `--canary`; not
`--reason`), answered within W and refused after W until `--again` (decision
777). A job's steps use the write capabilities as they land; waiting jobs pause
without the service.

## Expected

- The service per C42, its gate on the running revision and its canary.

## Plan

- Part of #187 (the umbrella).
- After #189 (the package on Effect UI and the first slice on both hosts); needs
  #190 and #331. Step 6 of the map's "Order to build" (C42, diagnosis), ahead of
  step 7's job writes.
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue), #331 (the throwaway `shem dev` fixture its tests run on).
- Gains with (works without, and adds what each brings when it lands): #250
  (actor status, with the code revision), #258 (serve each actor's code
  revision), #242 (an operator turn that sets state), #244 (rewind an actor to
  turn N), #245 (retry a defect attempt, submitted, under the attempt's key),
  #246 (fork an actor from turn N), #254 (hold and resume an actor).
- Map items: C42 (`research/console-functionality.md`).
- Guide sections: "Jobs (§5.4)"; "5.4 Jobs (C29, C42)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

All in `code/shem-console`, run by its `npm test`; file names proposed.
`Story.check` and `Story.explore` run a short budget under `npm test` and the
full one under `npm run properties`.

- **Unit** (`test/unit/job-service.test.ts`, #330's harness): a job command's
  normal form (action, connection, targets, method and argument, expectations,
  `--canary`; not `--reason`) gives one job id; each step's message id derives
  from the job, the actor and the attempt or turn; `Story.check` over generated
  commands that differ only in `--reason` gives one id.
- **Integration** (`test/integration/job-service.test.ts`, against #331's
  throwaway `shem dev` SQLite app): `shem console serve` on SQLite beside it: a
  rerun within W is answered and after W refused until `--again`; the canary and
  the gate on the running revision; abort; a redelivered step applied once; a
  waiting job pauses without the service and continues when it returns. Before
  the write capabilities land, the steps tested are those over today's routes
  (a call, as `shem call` makes it, and a cancel); each gained step (edit,
  rewind, retry, fork, hold) adds a named `describe` block to this file that
  lands with its ticket (#242, #244, #245, #246, #254).
- **System**, on #330's harness (`test/harness/`, a bare view over the job
  service's Logic), not on a screen ticket's files:
  `test/system/web/core-jobs.walk.ts` and `test/system/tui/core-jobs.frames.ts`:
  a job made through the harness view runs its steps, shows its tally, pauses
  when the service stops and continues when it returns. The Jobs screens
  (#223, #367) own their own walks and frames.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
