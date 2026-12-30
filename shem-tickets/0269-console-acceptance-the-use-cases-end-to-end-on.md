---
id: 269
title: "Console: acceptance, the use cases end to end on the web"
state: open
kind: test
area: [console, console-web, tests]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

`research/shem-ui-use-cases.md` holds 75 use cases (372 steps) and G-UI's five
Flows. Use cases 50, 57 and 68 need the terminal and belong to #380, the
terminal's acceptance.

## Expected

- Each web use case and each Flow as a test against the sample application, on
  each provider it names.

## Plan

- Part of #187 (the umbrella).
- After #189, #332 and every web screen a use case walks; it grows with them,
  each use case's test landing with the last ticket it needs.
- Depends on: #268 (the test suite, porting the mock's behaviour checks), #270
  (the sample shop application and its incident, for tests and docs), #331 (the
  throwaway `shem dev` fixture that seeds it), #332 (the Playwright walks it
  runs on).
- Guide sections: "Flows" (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

In `code/shem-console`, Playwright over the real `shem console --web`
(#332), on the sample shop and its incident through #331; file names proposed.

- **System**: `test/system/web/usecases/uc-NN.walk.ts`, one per web use case
  (all 72; 50, 57 and 68 are #380's), each walking its steps by keys and
  asserting its "Satisfied" line; `test/system/web/usecases/flows.walk.ts` for
  G-UI's five Flows.
- **Before it can run,** a use case's file holds a `test.todo` naming the ticket
  it waits on, so the suite reports how many are pending and on what; the todo
  becomes the walk when that last ticket lands.
- Each runs on every provider its use case names: memory and SQLite under `npm
  test`; Cluster, Cloudflare local and Golem under `npm run properties`, each
  starting its own throwaway server through that provider package's harness
  (never an outside Golem server).
- All 72 web use cases and the five Flows pass.
