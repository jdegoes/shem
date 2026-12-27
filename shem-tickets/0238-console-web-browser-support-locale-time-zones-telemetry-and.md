---
id: 238
title: "Console web: browser support, locale, time zones, telemetry and error reporting"
state: open
kind: chore
area: [console-web, console]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

Nothing decides which browsers the console supports (the mock uses `:has()`, the
Notification and Clipboard APIs, sandboxed frames), its language and number
format ("1 284" groups with a thin space), the time zone of displayed times,
config paths on Windows, or whether the console reports errors or telemetry.

## Expected

- Decisions logged: a browser matrix; English-only or a locale; times in the
  user's zone with the connection's shown; Windows paths; no telemetry, and
  local error logs the user can copy into a report.

## Plan

- Part of #187 (the umbrella).
- Depends on: #189 (spike Effect UI with the actor list, actor detail and live
  tail).
- Guide sections: "Conventions" (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- CI runs the walk on each supported browser.
