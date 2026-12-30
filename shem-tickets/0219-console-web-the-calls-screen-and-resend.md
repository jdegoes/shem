---
id: 219
title: "Console web: the Calls screen and resend (C8)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [509, 714, 720, 780, 784, 817, 818, 915, 916]
resolution: null
closed_by: null
---

## Problem

Calls lists every call the provider keeps: kind, target, handle, idempotency
key, status, end and age; a call whose caller has gone is muted, "caller gone,
still running" (decision 509). It follows a stream, bulk-cancels, and resends an
`Unavailable` or `StoreRefused` call with its original key, one row or as a job
for the rows an outage left (decision 817), naming each receipt's outcome: it
attaches, hears the kept end, or runs (decision 818); on a held actor it is
queued; a late Resend past the window asks for the typed key; `NoSuchMethod` and
`ArgumentUndecodable` are left out with their reason.

## Expected

- The screen and its dialogs per G-UI §5.1 over `shem calls` (ticket 67) and
  `shem cancel` (ticket 70).
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #363.

## Plan

- After #189; needs #195 and #208. Step 2 of the map's "Order to build" for the
  screen; resend of one row is a write over today's routes (step 7, with C23
  and C31), and resend as a job lands with #222 (`describe("resend")` in #222's
  files).
- Gains: a call's link to its turn in History reads the journal and comes with
  #240 (step 3); until then the row links to the actor's detail.
- Degraded state: Until #251 (blocked) lands, filters run client side over
  loaded pages and the screen says so, the marked degraded state.
- Terminal counterpart: #363.
- Part of #187 (the umbrella).
- Depends on: #195 (the frame), #208 (the dialog frame, confirmation, refusals,
  stale guard and copy as command).
- Gains with (works without, and adds what each brings when it lands): #240 (a
  turn journal on `shem dev`), #222 (the bulk dialog and creating a job), #251
  (server-side queries over actors and calls), #254 (hold and resume: a resend
  to a held actor is queued).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  16, 41.
- Map items: C8 (`research/console-functionality.md`).
- Guide sections: "Calls (§5.1)"; "5.1 Calls (C8)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-28-invocations.png`,
  `web-53-calls.png`, `web-54-calls-attach.png`, `web-97-golem-calls-501.png`,
  `web-107-calls-resend-gone.png`, `web-162-calls-cancel-receipt.png`,
  `web-163-calls-interrupt-open.png`, `web-170-calls-after-cancel.png`,
  `web-171-calls-after-interrupt.png`, `web-190-calls-not-ran.png`, and 3 more
  in the map's trace for C8.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `calls.test.ts` (Story: the columns; a call whose
  caller has gone is muted, "caller gone, still running", decision 509; resend
  names each receipt's outcome (attaches, hears the kept end, runs, decision
  818), the typed key past the window; `NoSuchMethod` and
  `ArgumentUndecodable` left out with their reason; without S10 the filter runs
  client side over loaded pages and the screen says so; the printed resend
  command shell-quotes its key and argument).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `calls.test.ts`: the list matches `shem calls`; resending an
  `Unavailable` call with its original key, one row, runs it once under that
  key; before #240 a row links to the actor.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `calls.walk.ts`: the list, a filter with the client-side note,
  a single resend and the late case. Use cases 16 and 41 run end to end in #269;
  Calls is a parity scenario in #334.
- Lands with #254: `describe("held actor")` (a resend queued). Lands with #240:
  `describe("turn link")`. Lands with #251: `describe("server-side filter")`.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
