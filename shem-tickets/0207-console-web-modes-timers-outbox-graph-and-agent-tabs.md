---
id: 207
title: "Console web: Modes, Timers, Outbox, Graph and Agent tabs (C9, C16, C18, C19)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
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

## Plan

- Part of #187 (the umbrella).
- Depends on: #202 (actor detail, its header, its trouble and opening on Golem),
  #216 (Cancel, interrupt and restart), #240 (a turn journal on `shem dev`).
- Gains with (works without, and adds what each brings when it lands): #249
  (richer events), #263 (timers in `inspect`).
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

- Walk tests per tab; the modes list read by a screen reader.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
