---
id: 217
title: "Console web: Hold and Resume, one actor and bulk (C32)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [741, 758, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Hold keeps an actor's inputs undelivered until Resume, with each provider's
bound on a caller's first wait; a check may propose a hold after N failures in a
row (decision 741, never automatic); bulk hold and resume run over marked rows
(`web-289`).

## Expected

- The dialog per G-UI §4.14 for one actor; bulk hold and resume with #222.
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #361.

## Plan

- After #189; needs #208 and #254 (S13). Hold is that write (C32 "rests on
  S13"), so the dialog ships only with it. Step 7 of the map's "Order to build"
  (writes: C32, after C24 to C27 and C30).
- Degraded state: on a connection whose Shem does not serve S13 (#331's
  capability stub), Hold and Resume are shown disabled with their reason
  ("unsupported" on the connection), the marked degraded state.
- Bulk hold and resume land with #222, as `describe("hold")` and
  `describe("resume")` in #222's files; this ticket does not wait for it.
- Terminal counterpart: #361.
- Part of #187 (the umbrella).
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #254 (hold and resume an actor).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  18, 40.
- Map items: C32 (`research/console-functionality.md`).
- Guide sections: "Hold dialog (§4.14)"; "4.14 Hold (C32)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-48-dialog-hold.png`,
  `web-102-fork-resume.png`, `web-117-hold-done.png`,
  `web-150-resume-result.png`, `web-151-invoke-while-held.png`,
  `web-152-invoke-held-fork.png`, `web-156-actors-held-row.png`,
  `web-166-invoke-queued-held.png`, `web-167-resume-queued-dialog.png`,
  `web-168-resume-queued-result.png`, and 8 more in the map's trace for C32.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `hold.test.ts` (Story: the dialog names the
  provider's bound on a caller's first wait; a check's proposed hold after N
  failures in a row is only proposed, never run, decision 741; a hold and a
  resume store no turn and do not move the actor in the list, decision 758;
  disabled with its reason without S13).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `hold.test.ts`: a held actor's inputs stay undelivered, Resume
  delivers them in order, an operator turn passes the hold; on #331's capability
  stub (`test/fixture/capability-stub.ts`) without S13, Hold is disabled and no
  route is called.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `hold.walk.ts`: hold and resume one actor, and the disabled
  state on the stub connection. Use cases 18 and 40 run end to end in #269; a
  held row is a parity scenario in #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
