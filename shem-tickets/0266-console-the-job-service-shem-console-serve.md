---
id: 266
title: "Console: the job service, `shem console serve` (C42)"
state: open
kind: feature
area: [console, provider-sqlite]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [777, 784]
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
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue).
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

- Laws tested: rerun within and after W, `--again`, canary, gate, abort,
  redelivery of a step; documented.
