---
id: 205
title: "Console web: History, turn detail, links to a turn, export and import (C14, C43)"
state: open
kind: feature
area: [console-web, console]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

History lists turns and attempts newest first (`42✗2`), refusals in place, the
removal variant and a defected timer; a turn's detail shows the decision, the
diff, the message, sender, handle, key and outputs, "Copy link to this turn" and
its actions (Rewind to here, Fork from here, Retry). On a connection with no
journal it shows the observed tape (what the console saw live) and Golem's
oplog. Export as test (C43) writes the journal as a Shem test that replays on
the memory provider; Import (`shem console history import`, `web-139`) loads
one.

## Expected

- History and turn detail per G-UI §4.2 from S1, the observed tape without it.
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #202 and #191; needs #240. Step 3 of the map's "Order to build".
- Degraded state (marked on screen): without a journal the tab shows the
  observed tape, marked as such, and Golem's oplog.
- Part of #187 (the umbrella). Terminal counterpart: #349.
- Depends on: #202 (actor detail, its header, its trouble and opening on Golem),
  #240 (a turn journal on `shem dev`), #191 (`shem console --web`, the local
  server the browser talks to).
- Gains with (works without, and adds what each brings when it lands): #248
  (serve an implementation's state Schema), #241 (the turn journal on every
  provider, its format settled), #214 (What-if and the reach).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  21, 44, 73.
- Map items: C14, C43 (`research/console-functionality.md`).
- Guide sections: "History tab and turn detail (§4.2)"; "4.2 History (C14)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-24-history.png`,
  `web-25-turn-attempt.png`, `web-26-turn-41.png`,
  `web-49-dialog-export-test.png`, `web-94-staging-observed-tape.png`,
  `web-96-golem-history-raw.png`, `web-103-retry-refused.png`,
  `web-131-removal-turn.png`, `web-139-history-import.png`,
  `web-174-request-defect.png`, and 1 more in the map's trace for C14, C43.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/history.test.ts`: Story tests of the list (`42✗2`,
  refusals in place, the removal variant, a defected timer) and a turn's
  detail; `test/unit/turn-link.test.ts`: "Copy link to this turn" round-trips.
- **Integration:** `test/integration/history.test.ts`, against #331's
  throwaway `shem dev` SQLite app with the sample shop: History matches the
  journal; Export as test writes `o-48213`'s journal as a Shem test that fails
  as production did and passes on the fix; `shem console history import` loads
  it back. Degraded: on a connection without a journal, played by #331's
  capability stub, the observed tape, marked as such; Golem's oplog for a Golem
  form, and under `npm run properties` on a throwaway Golem server the test
  starts through `code/shem-golem`'s harness. Gains: `describe("typed turn")`
  lands with #248, `describe("every provider")` with #241, and
  `describe("what-if from a turn")` with #214.
- **System:** `test/system/web/history.walk.ts`: Playwright, keyboard only:
  open History, a turn, `[` and `]`, copy link, export as test, and the
  observed-tape mark. Use cases 21, 44 and 73 are run end to end by #269; parity
  with #349 by #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
