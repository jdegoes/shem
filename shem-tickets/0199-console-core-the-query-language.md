---
id: 199
title: "Console core: the query language (C6)"
state: open
kind: feature
area: [console]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

One grammar for actors, calls, timers, events and jobs (`status:defect
type:order state.total>100`, `attempt:unanswered`, `handler:pay
attempt.version:v14 error~"…"`), with completion and a canonical text (used by
saved views, job ids and the agent). It exists only as the mock's `parseQuery`
and `completion`.

## Expected

- The grammar in core with its canonical form, completion, and errors that point
  at the token; evaluated by the provider where S10 serves the filter, otherwise
  over one page, saying which.
- A runner field, so Runners can open a runner's actors.

## Plan

- Part of #187 (the umbrella).
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue).
- Map items: C6 (`research/console-functionality.md`).
- Guide sections: "3 Actors (C5, C6, C7, C11, C45, C46)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-10-actors-completion.png`,
  `web-11-actors-parse-error.png`, `web-195-query-unanswered.png`,
  `web-267-query-error.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Unit and property tests over every form G-UI and the use cases quote.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
