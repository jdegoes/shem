---
id: 202
title: "Console web: actor detail, its header, its trouble and opening on Golem (C12)"
state: closed
kind: feature
area: [console-web]
assignee: console-web-detail
created: 2026-12-27
updated: 2026-12-31
decisions: [509, 514, 784, 915, 916, 1100, 1101, 1102, 1103, 1104, 1105, 1106, 1107]
resolution: fixed
closed_by: null
---

## Problem

The actor detail's header shows status, id, turn, mode, version and the actions,
and an attempt only when it came after the last stored turn; a band names the
actor's trouble, and G-UI's "Opens at its trouble" table sets the tab every link
opens at (History at a defect's attempt, Invocations at a stuck receipt, …). On
Golem opening is not read-only: an `inspect` applies a queued update first
(decision 514), so the console reads the revision from Golem's metadata and
warns "Opening applies the queued update to v15" before it inspects (`web-104`,
C11).

## Expected

- The header, bands and trouble table per G-UI §4, used by every link; the Golem
  warning before an inspect that would update.
- The trouble table lives in the host-free core, so the TUI (#347) opens actors
  the same way.
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #195. Step 2 of the map's "Order to build". On Golem the header's
  revision comes from an inspect until #261 lands (a gain, step 5).
- Degraded state (marked on screen): without #250 and #258 the header's status
  and revision come from `inspect` and are marked "as inspected".
- Part of #187 (the umbrella). Terminal counterpart: #347.
- Depends on: #195 (the frame).
- Gains with (works without, and adds what each brings when it lands): #250
  (actor status, with the code revision), #258 (serve each actor's code
  revision), #261 (read an agent's revision and queued update without an
  inspect).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  1.
- Map items: C12 (`research/console-functionality.md`).
- Guide sections: "Actor detail (§4)"; "4 Actor detail (C12)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-15-state-tree.png`,
  `web-23-more-menu.png`, `web-30-outbox-empty.png`, `web-81-actor-1024.png`,
  `web-104-golem-queued-update.png`, `web-149-canary-after-job.png`,
  `web-175-golem-opened.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/actor-detail.test.ts`: Story tests of the header and
  bands; (`Story.check`: a short budget under `npm test`, the full one under
  `npm run properties`) over the trouble table that every kind of trouble opens
  its tab (History at a defect's attempt, Invocations at a stuck receipt); the
  attempt shows only when it came after the last stored turn.
- **Integration:** `test/integration/actor-detail.test.ts`, through the real
  Shem client and the web backend against #331's throwaway `shem dev` SQLite
  app with the sample shop: the header matches `shem inspect`. Degraded: status
  and revision come from `inspect`, marked "as inspected"; on a Golem form,
  played by #331's capability stub, the warning comes before an inspect that
  would update (and under `npm run properties` on a throwaway Golem server the
  test starts through `code/shem-golem`'s harness). Gains: `describe("status")`
  lands with #250 and #258, and `describe("golem revision")` with #261.
  Which is which (decision 1107): the stub's `shem-golem` table stands in only
  for the console's handling of an answer's shape (no inspect before Open, one
  after). What Golem itself does is claimed only by the real-Golem tier
  (`test/golem/actor-detail.test.ts`, the properties tier "golem actor
  detail"): no request reaches the agent before Open, and the header matches
  the router's own inspect. That Golem's inspect applies a queued update
  (decision 514) is shem-golem's to prove and is not retested here.
- **System:** `test/system/web/actor-detail.walk.ts`: Playwright opens an actor
  from each list at its trouble, sees the "as inspected" mark and backs out
  with `Esc`. Use case 1 is run end to end by #269; parity with #347 by #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: built on branch console-web-detail. The trouble table
  (`src/core/trouble.ts`), the header's screen (`src/core/actor-screen.ts`)
  and the detail's Logic (`src/core/actor-detail.ts`) are in the core. The
  view is `WebActorDetail` in `src/web/views.ts`. No file under src/tui
  changed.
- 2026-12-31: decisions 1101 to 1107, all but 1107 provisional, for John:
  - 1101: the guide's tabs are held in `at`.
  - 1102: the console's `ActorStatus`.
  - 1103: the Golem ask on every open.
  - 1104: the troubles `inspect` names.
  - 1105: digits 1 to 8 select the guide's tabs, and 9 Events.
  - 1106: parity leaves out the status chip until #347.
  - 1107: what the stubs and the Golem tier each claim.
- 2026-12-31: **the terminal's gap until #347.** The terminal draws State
  for every `DetailTab` (History, Modes, Invocations, Timers, Outbox,
  Graph, Agent). `test/unit/tui/actor-detail-fallback.play.ts` checks
  that it draws the same frame as State for each, by screen and by
  link. The terminal also opens at State, not at the trouble, and draws
  no header status. The parity test leaves out the web's
  `.detail-status` (its comment names ticket 347) until #347 builds the
  terminal's header.
- 2026-12-31: the first full `npm test` failed (exit 1) at the web tier.
  At 1 200 px and wider, the closed More menu still took a box over the
  list beside the detail, and `frame.walk.ts` and `actors-list.walk.ts`
  found the overlaps. Fixed in the stylesheet (a closed menu is not
  drawn). Those walks and the new one then passed (25 tests, exit 0).
- 2026-12-31: runs, each exit code read from the run's own process:
  - On the merge of main at 6ecf9428a: `npm test` exit 0 (unit,
    integration, web, tui, parity, acceptance). `npm run properties`
    exit 0, every tier: unit (full budgets), web timing, web on
    Firefox, web on WebKit, tui timing, integration (full), and the new
    "golem actor detail", which passed in 60 s on a throwaway server of
    shem-golem's harness, harness exit 0. Its server log, gzipped, is
    `code/shem-console/evidence/ticket-202/golem-actor-detail-server.log.gz`.
  - On the clean merge of main at a2b19c375 (ticket 418: CI, the TUI
    timing budget, docs, nothing under src/): `npm test` exit 0. The
    properties run that followed was stopped on the coordinator's word,
    and the 6ecf9428a pass above stands for it.
  - On the merge of main at 5314ccdc6 (ticket 415's web list changes):
    `npm test` exit 0.
  - On the merge of main at 677d06ff7 (ticket 416): the stand-in
    `test/fixture/over-io.ts` is gone. 202's plays now go through
    settled.ts's `overIo`, and `plays-over-io.test.ts` passes. The
    `npm test` on that tree is the squashed commit's. The properties
    check for the 415 and 416 merges is the coordinator's one combined
    `npm run properties` on main's tip once 202 lands, cited here when
    it is done.
  - Earlier on b8a1b55ea: `npm test` exit 0, and `npm run properties`
    exit 0 with all seven tiers.
  - `npm test` in `code/shem-website` exit 0 (42 pages, 0 broken
    links), and `markdownlint .` exit 0.
- 2026-12-31: the combined `npm run properties` for tickets 415, 416
  and 202 on main `72aeda789` exited 0 on all seven tiers: unit (full
  budgets), web timing, web on Firefox, web on WebKit, tui timing,
  integration (full) and golem actor detail. Its throwaway Golem
  server's log is kept in
  `code/shem-console/evidence/ticket-202/golem-actor-detail-server-72aeda789.log.gz`.
