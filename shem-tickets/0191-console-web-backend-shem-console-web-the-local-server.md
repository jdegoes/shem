---
id: 191
title: "Console web backend: `shem console --web`, the local server the browser talks to"
state: open
kind: feature
area: [console, console-web, http]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

The map says the web console is a local server, not a static page: it holds the
connection's bearer token and the model's key (the browser never sees either),
proxies the model, loads the application module for What-if and the reach, and
talks to the job service.

## Expected

- `shem console --web` serves the UI on loopback and an API only the UI uses:
  Shem's routes proxied per connection with the token added server-side, the
  model proxy (redaction applied here), What-if's module host, the job service's
  client.
- Each browser window holds its own connection (a session per tab), and the
  backend watches jobs on every saved connection so a notification can come from
  another one (`web-301`).
- Server-sent streams for live views with reconnect and backpressure.
- It can host the application module in memory as a connection (C1), and load a
  second, older module for the rollback preview (C20).

## Plan

- The security ticket sets its threat model and checks; the versioning ticket
  its API versioning.
- Part of #187 (the umbrella).
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue).
- Guide sections: "1 Connect (C1, C2, C3)"; "10 Settings"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Tests: the token and key never reach the browser; two windows on two
  connections stay apart; a dropped stream resumes.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
