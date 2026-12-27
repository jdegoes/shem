---
id: 227
title: "Console: check export and alert routing (C44)"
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

The job service exports each check's count as metrics and routes a firing check
to a webhook or pager, with a test send.

## Expected

- C44 per the map, configured in Settings.

## Plan

- Part of #187 (the umbrella).
- Depends on: #266 (the job service, `shem console serve`), #226 (Checks), #277
  (the checks engine).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  43.
- Map items: C44 (`research/console-functionality.md`).
- Guide sections: "10 Settings" (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-85-settings-check-export.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- A test send reaches a stub receiver; the scan stays within C11's limits.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
