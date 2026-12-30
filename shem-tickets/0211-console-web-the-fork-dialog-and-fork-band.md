---
id: 211
title: "Console web: the Fork dialog and fork band (C30)"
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

Fork makes a new actor of the same type under a fresh `create:` key from turn
N's state, held and with no mode; the band marks it everywhere; resuming or
invoking on it is "live" and reaches real actors and functions; "Compare with
source" diffs it with its source (C15); "Apply my edits to source" opens Edit on
the source. A fork cannot be removed until S14, so production asks for the typed
key to create one. Resume asks for the typed key whenever the fork's methods
reach real actors or functions, on every connection, until S5's peer isolation
is decided (G-UI 4.8 "Resume").

## Expected

- The dialog, band, "Compare with source" and apply-to-source per G-UI §4.8;
  Resume naming the fork's reach, behind the typed key on every connection when
  the reach is not empty.
- Forks are tagged `forked:yes` and left out of checks and counts (C21, C30).
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #208, #205, #203, #212, #214 and #215; needs #246 (S5) and #254 (S13):
  C30 "rests on S5, S13", so the dialog ships only with them. Step 7 of the
  map's "Order to build".
- Degraded state (marked on screen): on a connection whose Shem does not serve
  S5 or S13 (#331's capability stub), Fork shows disabled with the reason.
  Until #255 (a gain) lands a fork cannot be removed, Remove is not shown, and
  production asks for the typed key to create one.
- Bulk fork from marked rows lands with #222, as `describe("fork")` in #222's
  files; this ticket does not wait for it.
- Part of #187 (the umbrella). Terminal counterpart: #355.
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #205 (History, turn detail, links to a turn, export and
  import), #246 (fork an actor from turn N), #254 (hold and resume an actor),
  #203 (the State tab, the scrubber and diffs: Compare with source), #212 (the
  Edit state dialog and bulk patch), #214 (What-if and the reach), #215 (the
  Invoke dialog and New actor).
- Gains with (works without, and adds what each brings when it lands): #255
  (remove an actor).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  12.
- Map items: C30 (`research/console-functionality.md`).
- Guide sections: "Fork dialog and fork band (§4.8)"; "4.8 Fork (C30)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-36-dialog-fork.png`,
  `web-37-fork-result.png`, `web-38-dialog-whatif-fork.png`,
  `web-42-dialog-apply-edits.png`, `web-101-fork-whatif-on-source.png`,
  `web-102-fork-resume.png`, `web-129-fork-prod-typed.png`,
  `web-136-fork-whatif-no-mode.png`, `web-152-invoke-held-fork.png`,
  `web-155-fork-fresh-history.png`, and 2 more in the map's trace for C30.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/fork.test.ts`: Story tests of the dialog (source, turn,
  new key, "this one holds none"), the band, "Compare with source", "Apply my
  edits to source" (the fork's operator turns as one patch, guarded by the
  source's turn), Resume naming the reach and asking for the typed key on every
  connection when the reach is not empty (and not when it is empty), the typed
  key to create on production without S14, disabled with its reason without S5
  or S13; `Story.check` over generated actors that forks (`forked:yes`) are left
  out of checks and counts (a short budget under `npm test`, the full one under
  `npm run properties`).
- **Integration:** `test/integration/fork.test.ts`: the real Shem client through
  the core and the web backend, against #331's throwaway `shem dev` SQLite app
  with the sample shop, a fork from turn N has turn N's state, a fresh `create:`
  key, starts held with no mode, Compare with source shows the diff Shem's two
  states give, apply-to-source lands one operator turn on the source and is
  refused when the source's turn moved, and resuming it reaches real actors; on
  #331's capability stub (`test/fixture/capability-stub.ts`) without S5, Fork is
  disabled.
- **System:** `test/system/web/fork.walk.ts`: Playwright over the real `shem
  console --web`, keyboard only: use case 12's flow, Compare with source, Resume
  with its typed key on a local connection. Use case 12 is also run end to end
  by #269; parity with #355 by #334.
- Lands with #255: `describe("remove")` in `fork.test.ts`.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
