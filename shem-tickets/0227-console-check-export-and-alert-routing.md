---
id: 227
title: "Console: check export and alert routing (C44)"
state: open
kind: feature
area: [console, console-web, console-tui]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

The job service exports each check's count as an OpenTelemetry metric and
posts a webhook when a check starts or stops firing, for the paging tools a team
already has, while the job service runs, with a test send of one redacted sample
(C44, G-UI "10 Settings").

## Expected

- C44 per the map, configured in Settings.
- Built in the host-free core (`src/core/`, no `effect/ui/html` or
  `@effect/ui-opentui` import), in the job service (#266); both hosts configure
  it in Settings (#233 on the web, #375 in the terminal) and Checks shows its
  status (#226, #370), each when both have landed.
- The OpenTelemetry endpoint and the webhook URL are set in Settings; the test
  send posts one redacted sample firing and shows the answer.

## Plan

- After #189; needs #266 and #277 (the core's checks engine, not a host's
  screen). Step 6 of the map's "Order to build" (C44).
- Used by both hosts; it has no terminal counterpart of its own.
- Part of #187 (the umbrella).
- Depends on: #266 (the job service, `shem console serve`), #277 (the checks
  engine).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  43.
- Map items: C44 (`research/console-functionality.md`).
- Guide sections: "10 Settings" (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-85-settings-check-export.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `check-export.test.ts` (pure: a check's count encoded
  as an OpenTelemetry metric; a webhook body on start and on stop of firing;
  the test send's sample redacted; `Story.check` over generated check
  histories: each start and each stop posts once, none while steady
  (a short budget under `npm test`, the full one under `npm run properties`)).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `check-export.test.ts`: with a job service, an OTLP stub
  receiver gets each check's count as a metric; a webhook stub gets one post
  when the incident's check starts firing and one when it stops (after the fix);
  the test send reaches the stub with redacted values; the scan stays within
  C11's limits (requests counted).
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `check-export.walk.ts`: set the endpoint and webhook in
  Settings (#233) and send a test; the terminal's half is in #375. Use case 43
  runs end to end in #269.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
