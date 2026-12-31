---
id: 221
title: "Console web: Events, the live tail (C10)"
state: open
kind: feature
area: [console-web]
assignee: console-web-events
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Events shows each delivery as it happens in Shem's wire names, filtered by the
query language, paused and resumed, rate-capped ("1 000 of 1 920", 32 wires/s
shown). Where no stream exists it polls `inspect` and marks what changed, except
on Golem, where polling stays off (C11).

## Expected

- The tail per G-UI §5.3, with the unsupported state where a provider has none.
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #365.

## Plan

- After #189 (whose first slice has the tail); needs #195, #191 and #199. Step 2
  of the map's "Order to build".
- Degraded state: Where a provider has no stream the tail polls `inspect` and
  marks what changed; on Golem, where polling stays off (C11), it shows the
  unsupported state, never an empty table, until #265 lands.
- Terminal counterpart: #365.
- Part of #187 (the umbrella).
- Depends on: #195 (the frame), #191 (`shem console --web`, the local server the
  browser talks to), #199 (the query language).
- Gains with (works without, and adds what each brings when it lands): #249
  (richer events), #262 (serve `events`), #264 (a live tail without
  `--wrangler`), #265 (a live tail across actors).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  28.
- Map items: C10 (`research/console-functionality.md`).
- Guide sections: "Events (§5.3)"; "5.3 Events (C10)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-57-events.png`,
  `web-114-cluster-events.png`, `web-220-events-paused.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `events.test.ts` (Story: deliveries enter in order,
  pause holds and resume releases them, the cap reads "1 000 of 1 920" at 32
  wires/s; polling marks what changed; Golem's unsupported state, never an empty
  table; `Story.check` over generated event streams: the shown count never
  passes the cap (a short budget under `npm test`, the full one under `npm run
  properties`)).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `events.test.ts`: turns made by the test reach the tail through
  the backend's server-sent stream, a dropped stream resumes without loss, the
  filter applies; on #331's capability stub (`test/fixture/capability-stub.ts`)
  with no stream, the tail polls `inspect` within C11's budget (requests
  counted), and playing Golem it shows the unsupported state and polls nothing.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `events.walk.ts`: the tail at the cap, pause and resume, the
  unsupported state. Under `npm run properties`, the polling fallback on a
  throwaway Cluster server that shem-cluster's harness starts. Use case 28 runs
  end to end in #269.
- Lands with #249, #262, #264 and #265: a `describe` block each in
  `events.test.ts` (richer events; Cluster's, Cloudflare's and Golem's tails).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: assigned to the console-web-events branch (the frame
  agent), with decisions 1130 to 1139 (decision 1130).
