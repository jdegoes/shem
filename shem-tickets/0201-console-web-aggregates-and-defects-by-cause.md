---
id: 201
title: "Console web: aggregates and defects by cause (C45, C46)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 818, 915, 916]
resolution: null
closed_by: null
---

## Problem

Aggregates are views over many actors (counts by a state path's values, a
field's spread, time from one mode to the next). Defects by cause groups failed
actors by signature: the message with its literals masked, the handler and the
version of the latest attempt; each group has its count, first and latest
attempt, one example, and opens a query naming all three. Mock: `aggregateView`,
`causesNow`.

## Expected

- Both per the map, with the cost notice when they wake actors, and each cause's
  fixes (a job when a version fixes it, offered once #222 and #266 land and
  shown as its command until then; What-if and Edit for a request defect,
  decision 818).
- Cause masking lives in the host-free core, for the TUI (#346) and the agent.
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #200. Step 6 of the map's "Order to build" (diagnosis: C45).
- Degraded state (marked on screen): without #240 defects by cause groups only
  what the observed tape saw and says so; without #251 aggregates run over one
  page with the cost notice.
- Part of #187 (the umbrella). Terminal counterpart: #346.
- Depends on: #200 (the Actors list, saved views and the cost notice).
- Gains with (works without, and adds what each brings when it lands): #240 (a
  turn journal on `shem dev`), #251 (server-side queries over actors and calls),
  #222 and #266 (the bulk dialog and the job service: a cause's "make a job"
  fix).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  3, 26, 72.
- Map items: C45, C46 (`research/console-functionality.md`).
- Guide sections: "3 Actors (C5, C6, C7, C11, C45, C46)"; "7 Checks (C21, C22)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-108-actors-aggregate-mode.png`,
  `web-109-actors-aggregate-total.png`, `web-266-defects-by-cause.png`,
  `web-267-query-error.png`, `web-268-agent-by-cause.png`,
  `web-297-actors-aggregate-mode-time.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/causes.test.ts`: masking of numbers, keys and quoted
  values, with (`Story.check`: a short budget under `npm test`, the full one
  under `npm run properties`) that two messages differing only in literals share
  a cause; `test/unit/aggregates.test.ts`: counts by a path's values, a numeric
  path's spread (histogram) and the time between modes.
- **Integration:** `test/integration/causes.test.ts`, over #331's throwaway
  `shem dev` SQLite app with the sample shop: with the console's tail attached
  while #331 seeds the incident, the observed tape groups the 23 defects into
  their causes with counts, first and latest attempt, each group's query naming
  exactly its actors, and the screen says it read the tape. Degraded: no
  journal (the tape only, said), aggregates over one page with the cost notice,
  and the job fix shown as its command. Gains: `describe("journal causes")`
  lands with #240, `describe("served aggregates")` with #251, and
  `describe("job fix")` with #222 and #266.
- **System:** `test/system/web/causes.walk.ts`: Playwright over two causes,
  each opening its query and offering its fixes (decision 818); an aggregate
  with the cost notice. Use cases 3, 26 and 72 are run end to end by #269;
  parity with #346 by #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
