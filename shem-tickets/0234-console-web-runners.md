---
id: 234
title: "Console web: Runners (C47)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784, 793]
resolution: null
closed_by: null
---

## Problem

Runners shows the processes serving a connection: each runner's process (host
and pid, or worker name), protocol, running revision and last lease renewal,
"gone" after 10 s; memory and SQLite have one, the console's own process; on
Golem and Cloudflare "Runners are the provider's".

## Expected

- The screen per G-UI §11.

## Plan

- Part of #187 (the umbrella).
- Depends on: #195 (the frame), #259 (list the runners serving an application,
  with their leases).
- Gains with (works without, and adds what each brings when it lands): #258
  (serve each actor's code revision).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  35, 75.
- Map items: C47 (`research/console-functionality.md`).
- Guide sections: "Runners (§11)"; "11 Runners (C47)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-279-runners.png`,
  `web-280-runners-none.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Tests on Cluster with a runner stopped; on memory.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
