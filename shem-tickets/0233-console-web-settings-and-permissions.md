---
id: 233
title: "Console web: Settings and permissions (C35, C3)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Settings holds, in G-UI §10's order: Connections (writes off by default,
switched on per connection and per kind: invoke, cancel, retry, rewind, fork,
edit, repair, hold, bulk, deploy; `--read-only` forces them all off, C35), Agent
(model, guardrails, consent), Redaction, Checks (the stuck-receipt bound, the
requeue cap, the job gate's wait), Check export (C44: the OpenTelemetry endpoint
and the webhook URL, with a test send, #227), Keys (remap, single-key shortcuts
off, WCAG 2.1.4) and Display (stale time, theme, reduced motion, What-if's
manual mode), with the project file's shared settings marked. Roles come from
S11.

## Expected

- Settings per G-UI §10; writes off disables every write with "Writes are off
  for this connection" and a link here; a kind switched off disables that kind
  only; `shem console --read-only` (and `--web --read-only`) forces every kind
  off and Settings cannot switch one on.
- The permission is enforced in the backend (and the terminal's process), not
  only in the views: a write by any path (a key, the palette, an agent
  proposal, a direct request to the backend) is refused while its kind is off.
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #375.

## Plan

- After #189; needs #195 and #197. Step 2 of the map's "Order to build" (C35,
  C3).
- Degraded state: Until #252 (blocked) lands, roles are not shown, and the
  section says so: the marked degraded state.
- Terminal counterpart: #375.
- Part of #187 (the umbrella).
- Depends on: #195 (the frame), #197 (Connect, connections, the capability map
  and the project file).
- Gains with (works without, and adds what each brings when it lands): #252
  (roles on verifiers, and an audit record of every write), #227 (check export:
  its section; without it the section is not shown).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  31, 69.
- Map items: C35, C3 (`research/console-functionality.md`).
- Guide sections: "Settings (§10)"; "10 Settings"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `settings.test.ts` (Story: the sections in G-UI §10's
  order, the project file's shared settings marked; writes off disables every
  write with "Writes are off for this connection"; a kind off disables only that
  kind; `--read-only` keeps every kind off; a remap updates the key table, a key
  already bound is refused naming its action; without S11 the roles section says
  so; `Story.check` over generated permission sets: a write is enabled exactly
  when its connection and kind are on and `--read-only` is not set (a short
  budget under `npm test`, the full one under `npm run properties`)).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `settings.test.ts`: settings persist to `.shem/console.json` and
  `~/.config/shem/console.json` (a throwaway home); `permissions.test.ts`: with
  writes off, and with one kind off, a recording client sees no write route
  called on any write key, palette action or confirmed agent proposal of that
  kind, and a direct request to the backend's write API is refused (403) before
  Shem; under `--read-only` a request to switch writes on is refused.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `settings.walk.ts`: switch writes on and off per connection
  and per kind, start with `--read-only`, remap a key and drive a flow with it,
  and set check export's endpoint. Use cases 31 and 69 run end to end in #269.
- Lands with #252: `describe("roles")` in `settings.test.ts`.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
