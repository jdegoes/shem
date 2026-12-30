---
id: 206
title: "Console web: the Invocations tab, sequence and waterfall (C8, C17)"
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

Invocations shows what an actor serves and the calls it holds, with a sequence
and a waterfall over one invocation (C17); a step opens its turn; `x` interrupts
(C31). Mock: `tabInvocations`.

## Expected

- The tab per G-UI §4.4.
- Built on Effect UI: its Logic, Commands and Queries in the host-free core, its
  view in `effect/ui/html`, served by `shem console --web`.

## Plan

- After #202. Step 2 of the map's "Order to build" for the tab, step 6 for
  sequence and waterfall (C17); cancel and interrupt from the tab are gains of
  step 7.
- Degraded state (marked on screen): until #247 lands `x` on a running
  invocation shows disabled with the reason; without #249 durations come from
  receipts only.
- Part of #187 (the umbrella). Terminal counterpart: #350.
- Depends on: #202 (actor detail, its header, its trouble and opening on Golem).
- Gains with (works without, and adds what each brings when it lands): #216
  (Cancel, interrupt and restart), #247 (interrupt an invocation from outside),
  #249 (richer events), #241 (the turn journal on every provider, its format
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

- **Unit:** `test/unit/invocations.test.ts`: Story tests of served and held
  calls, the sequence and the waterfall over one invocation, a step opening its
  turn.
- **Integration:** `test/integration/invocations.test.ts`, against #331's
  throwaway `shem dev` SQLite app with the sample shop: the tab's calls match
  `shem calls`, and the waterfall's steps match the receipts' times. Degraded:
  `x` on a running invocation is disabled with its reason, and durations come
  from receipts only, said. Gains: `describe("cancel")` lands with #216,
  `describe("interrupt")` with #247, `describe("durations")` with #249.
- **System:** `test/system/web/invocations.walk.ts`: Playwright opens a step's
  turn and sees `x` disabled with its reason; its `describe("interrupt")` block,
  landing with #216 and #247, interrupts from the tab. Use cases 34, 46 and 47
  are run end to end by #269; parity with #350 by #334.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
