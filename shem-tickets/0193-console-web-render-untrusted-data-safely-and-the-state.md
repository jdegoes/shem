---
id: 193
title: "Console web: render untrusted data safely, and the State renderer sandbox (C13)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-31
decisions: [784, 915, 916]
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
- On the web host (`effect/ui/html`): Effect UI's text bindings only, and the
  renderer sandbox an `iframe`; the terminal's counterpart is #337.

## Plan

- After #192 and #194. Step 2 of the map's "Order to build".
- Part of #187 (the umbrella). Terminal counterpart: #337.
- Depends on: #194 (component library and themes), #192 (threat model and
  security of the backend, the browser and the agent).
- Map items: C13 (`research/console-functionality.md`).
- Guide sections: "4.1 State (C13, C15)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/untrusted.test.ts` (`Story.check`: a short budget under
  `npm test`, the full one under `npm run properties`): generated script,
  markup, control characters and oversized values fed through actor names, keys
  and ids, state, errors, events, log lines and transcripts; no view emits HTML
  from them; in attribute contexts no value becomes a `javascript:` or `data:`
  URL in an `href`, or raw text in a `title` or `style`; the renderer registry
  falls back to the tree on a missing, throwing or slow renderer.
- **Integration:** `test/integration/untrusted.test.ts`: an app on #331's
  throwaway `shem dev` SQLite app whose actor keys and ids (`<img src=x
  onerror=…>`, `javascript:alert(1)`), state, errors, log lines and transcript
  carry hostile values, read through the core and the web backend, arrives as
  data.
- **System:** `test/system/web/untrusted.walk.ts`: Playwright opens each
  screen that shows those values; no script runs (a `window.__pwned` canary
  stays unset), and links built from them are inert; a hostile renderer in the
  sandbox cannot read the page, its cookies or the backend; a `postMessage`
  from another origin or another window (a wrong `event.source`) is ignored,
  and the page accepts messages only from its own renderer frame; the renderer
  is cut off at its size and time limit.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-31: a renderer that throws falls back to the tree, in ticket 337's
  untrusted-text tests (its Done when's deferral).
