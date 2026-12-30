---
id: 202
title: "Console web: actor detail, its header, its trouble and opening on Golem (C12)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [514, 784, 915, 916]
resolution: null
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
- **System:** `test/system/web/actor-detail.walk.ts`: Playwright opens an actor
  from each list at its trouble, sees the "as inspected" mark and backs out
  with `Esc`. Use case 1 is run end to end by #269; parity with #347 by #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
