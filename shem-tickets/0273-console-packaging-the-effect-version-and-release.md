---
id: 273
title: "Console: packaging, the Effect version, and release"
state: open
kind: chore
area: [console, console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

The console ships with Shem (`shem console`), but its framework may need Effect
4.2+ while Shem declares `^4.1.2`, and the terminal host Bun or Node 26.4+; the
web bundle, fonts and their licences included, must work offline.

## Expected

- The package's dependencies and versions decided and documented; the bundle
  built into it; `code/README.md` and the publish script cover it.

## Plan

- Part of #187 (the umbrella).
- Depends on: #189 (spike Effect UI with the actor list, actor detail and live
  tail).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- A clean install runs `shem console --web` offline.
