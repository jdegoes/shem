---
id: 269
title: "Console: acceptance, the use cases end to end on the web"
state: open
kind: test
area: [console, console-web, tests]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

`research/shem-ui-use-cases.md` holds 75 use cases (372 steps) and G-UI's five
Flows. Use cases 50, 57 and 68 need the terminal and belong to the TUI's set.

## Expected

- Each web use case and each Flow as a test against the sample application, on
  each provider it names.

## Plan

- Part of #187 (the umbrella).
- Depends on: #268 (the test suite, porting the mock's behaviour checks), #270
  (the sample shop application and its incident, for tests and docs).
- Guide sections: "Flows" (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- All 72 web use cases and the five Flows pass.
