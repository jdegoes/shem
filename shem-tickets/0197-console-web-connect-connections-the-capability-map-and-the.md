---
id: 197
title: "Console web: Connect, connections, the capability map and the project file (C1 to C3)"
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

Connect lists targets (a local `shem dev` or `serve` found on its port, saved
connections to staging and production, Cloudflare and Golem with their own
credentials), shows what each provider serves (C2) and reads the shared project
file (`.shem/console.json`, C3: shared settings, check definitions, pinned
notes) while personal settings stay in `~/.config/shem/console.json`.
`viewConnect` is the reference; `web-216` shows the "old Shem" error.

## Expected

- Connect, add and test a connection, the switcher, and the capability map read
  from S12 when it exists and probed from today's routes until then.
- Pinned notes on actors and types (C3, `web-51`).
- Every screen decides what to show from the capability map, never from the
  provider's name.
- A read-only token's role shown on Connect (`web-288`); a module loaded in
  memory as a connection kind (C1).
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #191 and #195. Step 2 of the map's "Order to build".
- Degraded state (marked on screen): until #253 lands the capability map is
  probed from today's routes, and Connect marks it "probed".
- Part of #187 (the umbrella). Terminal counterpart: #343.
- Depends on: #191 (`shem console --web`, the local server the browser talks
  to), #195 (the frame).
- Gains with (works without, and adds what each brings when it lands): #253 (a
  route listing what a provider serves).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  29, 38.
- Map items: C1, C2, C3 (`research/console-functionality.md`).
- Guide sections: "Connect (§1)"; "1 Connect (C1, C2, C3)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-01-connect.png`,
  `web-02-connect-first-run.png`, `web-03-connect-capabilities.png`,
  `web-04-connect-error.png`, `web-05-connect-401.png`,
  `web-51-pinned-note.png`, `web-84-settings.png`, `web-114-cluster-events.png`,
  `web-115-golem-overview.png`, `web-130-cluster-overview.png`, and 6 more in
  the map's trace for C1, C2, C3.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/connect.test.ts`: Story tests of add, test and switch a
  connection, pinned notes (C3, `web-51`), and (`Story.check`: a short budget
  under `npm test`, the full one under `npm run properties`) over the project
  file's and personal settings' Schemas; `test/unit/no-provider-names.test.ts`:
  a static check that no file under `src/` branches on a provider's name, so the
  capability map is the only switch.
- **Integration:** `test/integration/capabilities.test.ts` (this ticket's file;
  #262 to #265 each add a `describe` block): the capability map probed through
  the real Shem client against #331's throwaway `shem dev` SQLite app, and
  memory, matches what each serves. `test/integration/connect.test.ts`: a
  read-only token's role on #331's gated variant (`web-288`); the "old Shem"
  error (`web-216`) against #331's capability stub playing an older Shem; a
  module loaded in memory as a connection (C1). Under `npm run properties`, the
  map against Cluster, Cloudflare local and Golem, each test starting its own
  throwaway server through that provider package's harness. Degraded: Connect
  marks the map "probed". Gain: a `describe("served map")` block, landing with
  #253, reads it from the route.
- **System:** `test/system/web/connect.walk.ts`: Playwright, keyboard only:
  first run, add a connection, test it, switch, a pinned note (`web-51`), the
  "probed" mark. Use cases 29 and 38 are run end to end by #269; parity with
  #343 by #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
