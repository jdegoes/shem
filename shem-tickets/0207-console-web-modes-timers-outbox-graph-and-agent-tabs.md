---
id: 207
title: "Console web: Modes, Timers, Outbox, Graph and Agent tabs (C9, C16, C18, C19)"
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

Modes draws the type's modes and transitions from its definition, the current
one marked, and the actor's path as a list (`v`, for a screen reader). Timers
shows its triggers (a `Timer.Sleep` cannot be cancelled; a Golem `triggerAt`
answers `cancelled: false`). Outbox shows its undelivered wires. Graph shows its
neighbours (C18). Agent shows a harness actor's transcript and tool calls (C19),
and interrupting a running prompt opens the interrupt dialog naming the prompt,
its spend and any running tool call. Mock: `tabModes`, `tabTimers`, `tabOutbox`,
`tabGraph`, `tabAgent`. The map builds C16, C18 and C19 at step 8.

## Expected

- Each tab per G-UI; a tab a provider cannot fill says why (Cluster's timers in
  `inspect` are a gap).
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #202. Step 2 of the map's "Order to build" for
  Timers and Outbox, step 8 for Modes, Graph and Agent (C16, C18, C19).
- Degraded state (marked on screen): a tab a provider cannot fill says why
  (Cluster's timers until #263).
- Part of #187 (the umbrella). Terminal counterpart: #351.
- Depends on: #202 (actor detail, its header, its trouble and opening on Golem).
- Gains with (works without, and adds what each brings when it lands): #216
  (Cancel, interrupt and restart: a timer's cancel), #240 (a turn journal on
  `shem dev`: the modes path from history), #249 (richer events), #263 (timers
  in `inspect`).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  24, 25, 27, 37, 55, 56.
- Map items: C16, C18, C19 (`research/console-functionality.md`).
- Guide sections: "Modes tab (§4.3)"; "Timers, Outbox and Graph tabs (§4.5)";
  "Agent tab (§4.15)"; "4.3 Modes (C16)"; "4.5 Timers, Outbox, Graph (C9, C18)";
  "4.15 Agent tab (C19)" (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-27-modes.png`,
  `web-31-graph.png`, `web-32-graph-static.png`, `web-33-agent-tab.png`,
  `web-299-modes-path-list.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/actor-tabs.test.ts`: Story tests of each tab: modes and
  transitions from the definition with the path as a list (`v`); a
  `Timer.Sleep` without Cancel; the Outbox's wires; the Graph's neighbours; the
  Agent tab's transcript and the interrupt dialog naming prompt, spend and
  running tool call.
- **Integration:** `test/integration/actor-tabs.test.ts`, against #331's
  throwaway `shem dev` SQLite app with the sample shop (its `support` harness
  actor included): each tab matches `shem inspect` and `shem timers`.
  Degraded: a Cluster form, played by #331's capability stub, says why its
  timers are missing (and under `npm run properties` on a Cluster the test
  starts through `code/shem-cluster`'s harness); a timer's Cancel is disabled
  with its reason. Gains: `describe("timer cancel")` lands with #216,
  `describe("modes path")` with #240, `describe("cluster timers")` with #263.
- **System:** `test/system/web/actor-tabs.walk.ts`: Playwright through every
  tab, the disabled Cancel's reason, and the modes list read through the
  accessibility tree as a screen reader would. Use cases 24, 25, 27, 37, 55
  and 56 are run end to end by #269; parity with #351 by #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
