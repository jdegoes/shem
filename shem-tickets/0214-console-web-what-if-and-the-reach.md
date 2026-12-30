---
id: 214
title: "Console web: What-if and the reach (C28)"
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

What-if runs one input again, or a new one, through the actor's code (the local
build when the console runs from the working tree) on a copy of a turn's state,
sending nothing; it runs as it opens, debounced as the input changes (a setting
turns it to manual), and, with no S17 fingerprint, says "not checked against the
deployed code"; with one it compares the code and labels any difference. It
shows the result, the state after and each request it would make. The backend
loads the module; the same machinery computes every dialog's reach.

## Expected

- What-if and the reach per G-UI §4.11, every outgoing call stubbed.
- The application module runs in a child process of the backend that holds
  neither the connection's token nor the model's key, so the application's code
  never runs where they are.
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #358.

## Plan

- After #189; needs #208 and #191. Step 3 of the map's "Order to build" (the
  developer's loop on `shem dev`, C28).
- Degraded state: Until #258 (blocked) lands, What-if says "not checked against
  the deployed code", the marked degraded state; on a provider without the
  journal (#241, blocked) What-if of a past turn is shown unsupported, with its
  reason.
- Terminal counterpart: #358.
- Part of #187 (the umbrella).
- Depends on: #208 (the dialog frame, confirmation, refusals, stale guard and
  copy as command), #191 (`shem console --web`, the local server the browser
  talks to).
- Gains with (works without, and adds what each brings when it lands): #241 (the
  turn journal on every provider, its format settled), #240 (a turn journal on
  `shem dev`), #258 (serve each actor's code revision).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  1, 22.
- Map items: C28 (`research/console-functionality.md`).
- Guide sections: "What-if dialog (§4.11)"; "4.11 What-if (C28)"
  (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-38-dialog-whatif-fork.png`,
  `web-44-dialog-whatif.png`, `web-45-dialog-whatif-local-v15.png`,
  `web-101-fork-whatif-on-source.png`, `web-136-fork-whatif-no-mode.png`,
  `web-145-removal-retry-replay.png`, `web-227-fork-whatif.png`,
  `web-271-refused-no-module.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `what-if.test.ts` (Story: the run starts as the
  dialog opens, debounced as the input changes, manual under the setting; "not
  checked against the deployed code" without S17; a past turn's What-if shown
  unsupported, with its reason, where no journal is served; `Story.check` over
  generated inputs: every outgoing call is stubbed, none reaches the client
  Layer (a short budget under `npm test`, the full one under `npm run
  properties`)); `reach.test.ts` (pure: a dialog's reach from a module's call
  graph, over generated call graphs with cycles and functions).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `what-if.test.ts`: the backend loads the sample shop's module
  and runs one input through it on a copy of the current state against the
  throwaway app; the app's store, calls and timers are unchanged after it, and
  no request leaves the backend (a recording proxy sees none);
  `what-if-sandbox.test.ts`: the module's child process is read from the test
  (its environment and argv): neither holds the token or the model's key, and a
  module that reads them finds nothing.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `what-if.walk.ts`: the developer flow (open What-if, change
  the input, read the result, the state after and each request it would make),
  and the "not checked" note. Use cases 1 and 22 run end to end in #269; the
  What-if dialog is a parity scenario in #334.
- Lands with #240: `describe("past turn")` in `what-if.test.ts` (What-if of a
  journaled turn). Lands with #258: `describe("fingerprint")` (the code
  compared and a difference labelled).
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.
