---
id: 206
title: "Console web: the Invocations tab, sequence and waterfall (C8, C17)"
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

Invocations shows what an actor serves and the calls it holds, with a sequence
and a waterfall over one invocation (C17); a step opens its turn; `x` interrupts
(C31). Mock: `tabInvocations`.

## Expected

- The tab per G-UI §4.4.

## Plan

- Part of #187 (the umbrella).
- Depends on: #202 (actor detail, its header, its trouble and opening on Golem),
  #216 (Cancel, interrupt and restart), #247 (interrupt an invocation from
  outside).
- Gains with (works without, and adds what each brings when it lands): #249
  (richer events), #241 (the turn journal on every provider, its format
  settled).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  34, 46, 47.
- Map items: C17 (`research/console-functionality.md`).
- Guide sections: "Invocations tab (§4.4)"; "4.4 Invocations (C8, C17, C31)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-28-invocations.png`,
  `web-157-invocations-durations.png`, `web-293-invocations-sequence-steps.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Walk tests: open a step's turn, interrupt from the tab.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
