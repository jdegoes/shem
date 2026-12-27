---
id: 239
title: "Console: versioning between console, backend, job service and Shem"
state: open
kind: feature
area: [console, http]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

A console may meet an older Shem (`web-216`'s "old Shem" error), a browser may
hold an old bundle after an upgrade, and the job service, the S1 journal format
(provisional) and the config files (`.shem/console.json`,
`~/.config/shem/console.json`) all have schemas that will change.

## Expected

- A version handshake with Shem (gaining S12), the backend API versioned with a
  reload prompt, and migrations for the job service and both config files.

## Plan

- Part of #187 (the umbrella).
- Depends on: #191 (`shem console --web`, the local server the browser talks
  to), #266 (the job service, `shem console serve`).
- Map items: C1, C42 (`research/console-functionality.md`).
- Guide sections: "1 Connect (C1, C2, C3)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-216-connect-old.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Tests across one version step each way.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
