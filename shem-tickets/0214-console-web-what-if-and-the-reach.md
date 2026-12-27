---
id: 214
title: "Console web: What-if and the reach (C28)"
state: open
kind: feature
area: [console-web, console]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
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

## Plan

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

- A test proves no request leaves; walk tests over the developer flow.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
