---
id: 189
title: "Console: spike Effect UI with the actor list, actor detail and live tail"
state: open
kind: feature
area: [console, console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [728, 736, 784]
resolution: null
closed_by: null
---

## Problem

The architecture note (`research/console-ui-architecture.md`) recommends Effect
UI end to end (Option A: `effect/ui/html` on the web, `@effect/ui-opentui` in
the terminal), with React DOM as the fallback (Option B). Effect UI is
experimental (launched 2026-12), needs Effect 4.2+ while Shem declares `^4.1.2`,
and its terminal host needs Bun or Node 26.4+ with FFI.

## Expected

- Working code that answers: can one core of `Logic` components, Commands,
  Queries and Atoms drive the actor list, the actor detail and the live tail in
  both hosts; how a stream enters the model; what the Effect bump costs Shem.
- A logged choice of Option A or B.

## Plan

- Build the three screens against a local `shem dev` on SQLite (the developer
  loop's default, decision 736), with `viewActors`, `viewActor` and `viewEvents`
  as the reference.
- Measure a 1 000-row list and a tail at the guide's 32 wires/s.
- Part of #187 (the umbrella).
- Map items: C5, C12, C10 (`research/console-functionality.md`).
- Guide sections: "3 Actors (C5, C6, C7, C11, C45, C46)"; "4 Actor detail
  (C12)"; "5.3 Events (C10)" (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- The choice is in DECISIONS.md and `console-ui-architecture.md`; every later
  ticket names the framework; the measurements are recorded.
