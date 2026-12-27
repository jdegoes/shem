---
id: 190
title: "Console core: domain Schemas, the Shem client, commands, queries and the copy catalogue"
state: open
kind: feature
area: [console]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [728, 746, 749, 750, 770, 784]
resolution: null
closed_by: null
---

## Problem

The map's "The console's own parts" lists a host-free core: domain Schemas
(actor ref, status, turn, event, query AST), a `ShemClient` service over the
routes, one command per action (shared by keys, palette, agent and CLI), queries
as streams, the query language, the checks, the agent session, the key table,
the route union and the jobs client. In the mock this role is split between
`fixture.js`'s models and `app.js`'s controller (`dialogFor`).

## Expected

- A `console` package in `code/` with no DOM or terminal import.
- Dialogs as data (decision 749): each write's fields, guard, confirmation and
  printed command, chosen by a core command, not by a host.
- One copy catalogue for both hosts (decisions 746, 750), with host-only strings
  marked, and one accessor per connection (decision 770).
- The route union and deep-link encoding: a link carries every piece of view
  state it needs, and resolves its connection by name (C7).

## Plan

- The query language, checks and agent session are built in their own tickets on
  this package.
- Part of #187 (the umbrella).
- Depends on: #189 (spike Effect UI with the actor list, actor detail and live
  tail).
- Guide sections: "Conventions"; "Keys"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Unit tests for every model it holds; the literal rule (no user-visible copy in
  a host) enforced by the ported lint.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
