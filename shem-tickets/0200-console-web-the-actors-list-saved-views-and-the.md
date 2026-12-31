---
id: 200
title: "Console web: the Actors list, saved views and the cost notice (C5, C7, C11)"
state: closed
kind: feature
area: [console-web]
assignee: console-web-list
created: 2026-12-27
updated: 2026-12-31
decisions: [502, 514, 757, 784, 915, 916, 1010, 1011, 1012, 1013, 1014]
resolution: fixed
closed_by: null
---

## Problem

The Actors list is paged, sorted by last activity, with columns for status,
type, key, mode, turn, version, activity, open receipts and chosen state paths
("add as column" from State). New rows wait behind "12 new · show" so the cursor
holds (decision 757). Marked rows feed bulk actions: "All N matching" only with
S10, otherwise "load all to act". `d` compares two marked rows; the focused row
takes the write keys; `c` with no row opens New actor. Before a scan that wakes
many actors the cost notice says how many requests it makes (C11).

## Expected

- The list per G-UI §3, saved views in the sidebar and as links, the cost notice
  and limits for every continuous scan (live counts, S9 status, the check
  exporter, the polling fallback, the agent's tools).
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #195 and #199; needs #275's core Logic (its terminal half does not gate
  this ticket). Step 2 of the map's "Order to build".
- Degraded state (marked on screen): without #251 "All N matching" is "load
  all to act"; without #250 status is marked "not served".
- Part of #187 (the umbrella). Terminal counterpart: #345.
- Depends on: #195 (the frame), #199 (the query language), #275 (live data,
  refresh after writes, and polling budgets).
- Gains with (works without, and adds what each brings when it lands): #250
  (actor status, with the code revision), #251 (server-side queries over actors
  and calls).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  5, 45 (compare two actors: `d` on two marked rows, with #203's comparison),
  51, 65.
- Map items: C5, C7, C11 (`research/console-functionality.md`).
- Guide sections: "Actors (§3)"; "3 Actors (C5, C6, C7, C11, C45, C46)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-10-actors-completion.png`,
  `web-12-actors-marked.png`, `web-13-actors-pane.png`,
  `web-14-actors-copy-link.png`, `web-90-staging-cost-notice.png`,
  `web-91-staging-filtered-page.png`, `web-104-golem-queued-update.png`,
  `web-124-bulk-cancel-marked.png`, `web-125-bulk-patch-marked.png`,
  `web-153-bulk-all-cancel.png`, and 10 more in the map's trace for C5, C7, C11.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/actors-list.test.ts`: Story tests of paging, sort, mark,
  `d` on two marked rows, the focused row's write keys and `c` with no row;
  (`Story.check`: a short budget under `npm test`, the full one under `npm run
  properties`) that new rows wait behind "N new · show" while the cursor has
  moved (decision 757); `test/unit/saved-views.test.ts`: a view round-trips as a
  link; `test/unit/cost-notice.test.ts`: the notice's count of requests for each
  continuous scan.
- **Integration:** `test/integration/actors-list.test.ts`, through the real
  Shem client and the web backend against #331's throwaway `shem dev` SQLite
  app with the sample shop: the list matches `shem actors`; a turn made by the
  test arrives behind "1 new · show"; the cost notice for a Cloudflare-local
  form, played by #331's capability stub, and under `npm run properties` on a
  Miniflare the test starts through `code/shem-cloudflare`'s harness.
  Degraded: "All N matching" reads "load all to act", and status "not served".
  Gains: `describe("all matching")` lands with #251, `describe("status")` with
  #250.
- **System:** `test/system/web/actors-list.walk.ts` (this ticket's file):
  Playwright, keyboard only: filter, sort, mark, save and open a view, copy a
  link, the cost notice, and mark two rows and press `d` to compare them (use
  case 45). Use cases 5, 45, 51 and 65 are run end to end by #269; parity with
  #345 by #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
