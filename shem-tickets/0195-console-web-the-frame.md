---
id: 195
title: "Console web: the frame (top bar, sidebar, panes, status bar, routing, narrow widths)"
state: closed
kind: feature
area: [console-web]
assignee: console-web-frame
created: 2026-12-27
updated: 2026-12-31
decisions: [784, 915, 916, 950, 970]
resolution: fixed
closed_by: null
---

## Problem

Every screen sits in the frame of G-UI "The frame › Web": the top bar
(connection switcher with colour band and writes-off lock, breadcrumb, search,
the live indicator `● live`, `○ paused`, `◐ stale` with its word, the agent
button, the user menu), the sidebar (`Ctrl-\` collapses it; sections with
counts, Checks' count, the Jobs badge, Runners, saved views), the main area with
a resizable right pane (`o` toggles full width), the docked agent panel, and the
status bar (capabilities in brief, the running job's chip, last update, `?
keys`). Below 1200px the header folds behind `⋯`, actions fold into More and the
agent panel overlays the content (`web/NOTES.md`, "Narrow"). Round 30 found the
mock's job links dropping view state and the Jobs badge disagreeing with the
chip (the fixture now derives `F.jobBadge` from `F.jobChip`).

## Expected

- The frame as specified; the user menu names the signed-in identity the audit
  records.
- Every link built by one route function that keeps the view's state; a dialog
  replaces the history entry, it does not push one.
- The job chip and the sidebar badge from the same core model, as the fixture's
  `F.jobBadge` and `F.jobChip` are.
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #194 and #190; needs #275's core Logic (its terminal half, through
  #336, does not gate this ticket). Step 2 of the map's "Order to build".
- Part of #187 (the umbrella). Terminal counterpart: #339 (and #340, its keys
  and focus).
- Depends on: #194 (component library and themes), #190 (domain Schemas, the
  Shem client, commands, queries and the copy catalogue), #275 (live data,
  refresh after writes, and polling budgets: its core Logic).
- Gains with (works without, and adds what it brings when it lands): #266 (the
  job service): the job chip and the Jobs badge. Until then both are absent and
  Jobs is marked "not served".
- Map items: C7, C40 (`research/console-functionality.md`).
- Guide sections: "The frame"; "Focus and Esc"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-01-connect.png`,
  `web-06-overview.png`, `web-80-agent-1024.png`, `web-81-actor-1024.png`,
  `web-88-stale.png`, `web-98-error.png`, `web-307-session-job-abort.png`,
  `web-308-session-job-guard.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/frame.test.ts`: Story tests of the frame's model (the
  live indicator's three states, the sidebar's counts, the narrow fold, the user
  menu naming the connection's identity) and (`Story.check`: a short budget
  under `npm test`, the full one under `npm run properties`) that the job chip
  and the Jobs badge always agree; a `describe("frame routes")` block in #190's
  `test/unit/routes.test.ts`: every link keeps the view's state, and a dialog
  replaces the history entry.
- **Integration:** `test/integration/frame.test.ts`, against #331's throwaway
  `shem dev` SQLite app with the sample shop: the frame's counts over the real
  Shem client and the web backend match `shem actors`; on #331's gated variant
  the user menu names the identity its token carries. Degraded: with no job
  service the chip and badge are absent and Jobs says "not served". Gain: a
  `describe("job chip")` block, landing with #266, has the chip and badge match
  the job service.
- **System:** `test/system/web/frame.walk.ts`: Playwright, keyboard only, opens
  every link from every list and checks no other view's state changed; the
  narrow layouts at 1024 and 800px; browser back and forward. Parity of the
  header facts with #339 by #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-30: Built (decision 950). The models are in the host-free
  core, `src/core/frame.ts` and `src/core/console.ts`; the web host draws
  them (`src/web/views.ts`), so #339 can draw the same ones. A type's
  list is a screen of its own, `/actors/<type>`.
- 2026-12-30: Degraded, each tested in that state: Shem keeps no
  identity or audit, so the user menu names the identity the
  connection's credential carries (JWT `sub`, else the token's
  fingerprint, else the OS user); no job service (#266), so no chip or
  badge and Jobs is "not served" (`describe("job chip")` is `it.todo`);
  no checks engine (#277), so Checks is "not served"; no journal (#240),
  said in the status bar; no agent, so its panel says not served.
  Runners and saved views (#199) are left out of the sidebar until they
  exist; Overview's entry comes with #198.
- 2026-12-30: Not built: dragging the pane's separator with the mouse
  (the keyboard's arrows resize it). The header's facts on the terminal
  are #339's, and their parity check #334's.
- 2026-12-30: Found and fixed on the way: Enter on a focused link or
  button was also read as the list's Enter by the document's shortcuts;
  each frame control now takes its own Enter.
- 2026-12-30: #334's parity reads the actor's pane only where the web
  splits it beside the list, and not the header's live indicator: both
  are frame facts whose parity comes with the terminal's frame, #339.
- 2026-12-30: Follow-up after the coordinator's review at 760 px
  (decision 970): below 1 120 px (140 columns) the detail replaces the
  list instead of overlapping it; a long key is cut with `…` on one
  line; the status bar drops hints whole; `events on` once the stream is
  answered (it stayed `events …` on a quiet application: the frame
  marked it served only on a first event); the user menu's tooltip is
  its name. `frame.walk.ts` checks each at 760 px and at 1 119, 1 120
  and 1 121 px.
- 2026-12-30: Second follow-up (decision 971). At 1 120 px the list's
  table ran under the detail pane while the panes' containers kept
  apart, so the walk's check passed. The check now compares every box
  of the list (card, table, each `th` and `td`) with every box of the
  detail. Run on the unfixed tree (b02161dcc's console), it failed at
  1 120, 1 121, 1 200 and 1 280 px (49, 49, 49 and 44 overlaps), and at
  1 366 px a cell ran past the list's card (791 px against 790.5). The
  fix: beside the detail the table is fixed at its column's width, the
  key cut with `…`. The check passes at 760, 1 119, 1 120, 1 121, 1 200,
  1 280, 1 366 and 1 440 px.
- 2026-12-31: the record of runs (the audit of closed console tickets): Console
  CI run 52905047948 on jdegoes/shem (f08982d, main at b74215988) passed `npm
  test` and `npm run properties` on all four runners, with this ticket and its
  two follow-ups in it; the website's `npm test` passed on main at 683993d8d (42
  pages and llms.txt, 0 broken links), so this ticket's docs build and link.
