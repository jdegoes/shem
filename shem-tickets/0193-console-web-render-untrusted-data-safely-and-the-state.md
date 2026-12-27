---
id: 193
title: "Console web: render untrusted data safely, and the State renderer sandbox (C13)"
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

Actor state, error text, events and harness transcripts are untrusted. C13's
renderer registry (keyed by Schema annotation) runs a renderer the application
supplies; on the web it must run in a sandboxed `iframe` without
`allow-same-origin`, under `default-src 'none'`, fed by `postMessage`.

## Expected

- No host renders untrusted text as HTML; the framework's text bindings only.
- The renderer sandbox as C13 specifies, with a size and time limit and a
  fallback to the tree view.

## Plan

- Part of #187 (the umbrella).
- Depends on: #194 (component library and themes), #192 (threat model and
  security of the backend, the browser and the agent).
- Map items: C13 (`research/console-functionality.md`).
- Guide sections: "4.1 State (C13, C15)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Tests feed script, markup and oversized values through state, errors, events
  and transcripts; a hostile renderer cannot read the page or the backend.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
