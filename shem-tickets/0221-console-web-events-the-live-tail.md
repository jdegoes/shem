---
id: 221
title: "Console web: Events, the live tail (C10)"
state: closed
kind: feature
area: [console-web]
assignee: console-web-events
created: 2026-12-27
updated: 2026-12-31
decisions: [784, 915, 916, 1130, 1131, 1132, 1133, 1134]
resolution: fixed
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
- 2026-12-31: built.
  - **Core:** `src/core/events.ts` adds `EventsLogic`, composed over
    event-tail.ts's tail. It adds the cap of 1 000 with the last
    minute's count and rate (decision 1131), and the filter over
    `EVENT_FIELDS` (decision 1132). Where no stream is served, it shows
    the unsupported state on Golem and Cloudflare, and elsewhere polls
    `inspect` within C11's budget (decision 1133).
  - **Web:** the view is `src/web/events-view.ts`.
  - **Shared files touched:**
    - `src/core/query.ts`: an optional `fields` in the context.
    - `src/core/copy.ts`: `events` and `web.events`.
    - `src/web/views.ts`: the Events mount.
    - `test/fixture/capability-stub.ts`: the providers' 501 on the
      stream, and the requests counted.
    - `test/unit/first-slice-tail.test.ts` and
      `test/system/web/first-slice-timing.walk.ts`: the screen's new
      count, and `data-received`.
    - `test/tiers.mjs`: the "web on Cluster" tier.
    - `.github/workflows/console.yml`: shem-cluster's `npm ci`.
  - **Tests:**
    - `test/unit/events.test.ts`;
    - `test/integration/events.test.ts`, with Node's EventSource
      stand-in `test/fixture/event-source.ts` and the `describe` blocks
      for #249, #262, #264 and #265;
    - `test/system/web/events.walk.ts`, with its Cluster part on
      shem-cluster's `test/console-runner.ts` through
      `test/fixture/cluster.ts`.
- 2026-12-31: an older Shem's 404 now names the missing route over the
  poll ("This Shem has no events route" and its answer). #331's
  fixture walk asks for that, and npm test's first full run failed
  there.
- 2026-12-31: `test/run.mjs --repeat` (decision 1134).
  - **Planted:** `SHEM_CONSOLE_PLANT=unit node test/run.mjs --repeat
    unit 2` printed "repeat: 0 of 2 passed", kept both logs, and exited
    1.
  - **The "web on Cluster" tier:** 10 of 10 passed in a row, exit 0,
    under the lock, at a load average of about 20. Each run took 32 to
    35 s, and none failed. The logs are kept gzipped in
    `code/shem-console/evidence/ticket-221/`
    (`web-on-cluster-run-1.log.gz` to `-10`). Each is vitest's summary:
    3 tests passed.
- 2026-12-31: merged main at 3ae770971 (ticket 344's terminal Overview).
  Its Golem past-cap case expected "No defect since Overview opened",
  but the stub's Golem events route now answers the router's real 501,
  so the card says the stream is not heard; the case now expects that.
  On the merge, npm test exited 0 (every tier) and `npm run properties`
  exited 0 (every tier, "web on Cluster" included). Closed.
- 2026-12-31: a combined `npm run properties` on main f85bec58d (221
  merged after 422) exited 0, with every tier passed: unit (full
  budgets), web timing, Firefox, WebKit, tui timing, integration (full),
  golem actor detail and web on Cluster. Its Golem server log is kept in
  `code/shem-console/evidence/ticket-221/golem-actor-detail-server-f85bec58d.log.gz`.
