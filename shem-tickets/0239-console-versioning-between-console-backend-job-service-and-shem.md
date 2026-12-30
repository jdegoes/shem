---
id: 239
title: "Console: versioning between console, backend, job service and Shem"
state: open
kind: feature
area: [console, http, console-tui]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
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
- Built in the host-free core (`src/core/`, no `effect/ui/html` or
  `@effect/ui-opentui` import), with the handshake used by both hosts: the web
  backend's API versioned with a reload prompt, and the terminal's client
  (#336).

## Plan

- After #189; needs #191. Step 2 of the map's "Order to build" (C1). The job
  service's store migration comes with #266 (step 6), a gain.
- Degraded state: Until #253 (blocked) lands, the handshake reads Shem's version
  only; an older Shem gets the "old Shem" error (`web-216`).
- Used by both hosts; it has no terminal counterpart of its own.
- Part of #187 (the umbrella).
- Depends on: #191 (`shem console --web`, the local server the browser talks
  to).
- Gains with (works without, and adds what each brings when it lands): #266
  (the job service, `shem console serve`: its store's migrations), #253 (a
  route listing what a provider serves).
- Map items: C1, C42 (`research/console-functionality.md`).
- Guide sections: "1 Connect (C1, C2, C3)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-216-connect-old.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `versioning.test.ts` (pure: the handshake's answer
  for each version pair; migrations of both config files, one step each way;
  `Story.check` over generated config files (a short budget under `npm test`,
  the full one under `npm run properties`)).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `versioning.test.ts`: an older Shem played by #331's capability
  stub (`test/fixture/capability-stub.ts`) (a recorded table of what that
  version serves) gets the "old Shem" error; an old bundle (built by the test
  with the previous API version number) against the backend gets the reload
  prompt; a newer config file is refused with its reason, an older one migrated.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `versioning.walk.ts`: Connect to the stub's older Shem shows
  the "old Shem" error; the reload prompt after the backend restarts with a new
  API version.
- Lands with #266: `describe("job service store")` in `versioning.test.ts`.
  Lands with #253: `describe("served routes")`.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
