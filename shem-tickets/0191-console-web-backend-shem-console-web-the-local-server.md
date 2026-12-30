---
id: 191
title: "Console web backend: `shem console --web`, the local server the browser talks to"
state: open
kind: feature
area: [console, console-web, http]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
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
- Each browser window holds its own connection (a session per tab), and, once
  the job service exists (#266), the backend watches jobs on every saved
  connection so a notification can come from another one (`web-301`).
- Server-sent streams for live views with reconnect and backpressure.
- It can host the application module in memory as a connection (C1), and load a
  second, older module for the rollback preview (C20).
- The backend of the web host: it serves the Effect UI (`effect/ui/html`) bundle
  and the API it talks to; the terminal host embeds its Shem client instead
  (#336).

## Plan

- After #189, which starts this server; needs #190. Step 2 of the map's "Order
  to build".
- The security ticket sets its threat model and checks; the versioning ticket
  its API versioning.
- Part of #187 (the umbrella). Terminal counterpart: #336.
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue).
- Gains with (works without, and adds what it brings when it lands): #266 (the
  job service): the job-service client and the job watch over saved
  connections. Until then the backend serves no job routes, and the UI marks
  jobs "not served".
- Guide sections: "1 Connect (C1, C2, C3)"; "10 Settings"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/backend-session.test.ts`: the session-per-tab model,
  and the job watch over saved connections as a pure function of job events.
- **Integration:** `test/integration/web-backend.test.ts`, against #331's gated
  variant (`shem dev --host 0.0.0.0` with a bearer-token verifier, decision
  916), which refuses a request without the token: the backend's requests
  succeed, so it adds the token, and neither the token nor the model key (sent
  to a recording model stub) appears in any response, the page or the
  browser's storage; two sessions on two connections stay apart; a dropped
  server-sent stream resumes from its last element, and a slow reader holds the
  server's buffer at its bound; a module hosted in memory serves as a
  connection (C1); an older module loads for the rollback preview (C20);
  What-if's module host runs one turn. Degraded: with no job service the job
  routes answer "not served". Gain: a `describe("job watch")` block, landing
  with #266, has a job on another saved connection reach this session.
- **System:** `test/system/web/backend.walk.ts`: Playwright opens the printed
  URL, the secret leaves the URL after the first load, and two windows on two
  connections show their own data; its `describe("notification")` block,
  landing with #266, sees a notification from another connection
  (`web-301`).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
