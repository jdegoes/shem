---
id: 238
title: "Console web: browser support, locale, time zones, telemetry and error reporting"
state: open
kind: chore
area: [console-web, console]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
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
- Built on Effect UI's web host (`effect/ui/html`, served by `shem console
  --web`); the decisions hold for the core's formatting, which the terminal
  shares.

## Plan

- After #189 (the package on Effect UI and the first slice on both hosts).
- Terminal counterpart: the terminal's locale, time zone and colour parts are in
  #341, its platforms in #379.
- Part of #187 (the umbrella).
- Depends on: #189 (the package on Effect UI and the first slice on both hosts).
- Guide sections: "Conventions" (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `format.test.ts` (pure: "1 284" grouped with a thin
  space, times in the user's zone with the connection's shown, over generated
  zones; Windows config paths).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `error-log.test.ts`: an error from the throwaway app is written
  to the local error log the user can copy, and nothing is sent anywhere (a
  recording proxy sees no telemetry).
- **System** (`test/system/web/`, Playwright over the real `shem console
  --web`): `platform.walk.ts`: the first-slice walk keyboard only, on Chromium
  under `npm test`, and on Firefox and WebKit under `npm run properties` (their
  browsers installed by `npx playwright install firefox webkit` in #335's CI
  job, and the walk says it skipped a browser not installed).
- All under `npm test` in `code/shem-console`.
