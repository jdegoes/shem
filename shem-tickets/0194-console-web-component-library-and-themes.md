---
id: 194
title: "Console web: component library and themes"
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

The mock's components are string helpers in `app.js` (`chip`, `kbd`, `wbtn`,
`copyBtn`, `dlg`, `typedConfirm`, `sparkline`, `crumbs`, `toastHtml`,
`skeletonRows`, `errorState`, `unsupported`, `staleNote`) over `kit.css` and
`app.css`. Its status glyphs (✗, ⑂, ⏸) come from system fonts through `local()`,
so they render differently per OS; the light theme is a `data-theme` switch
only, with no `prefers-color-scheme` or `prefers-reduced-motion`.

## Expected

- The design ticket's components on the chosen framework: status chip (glyph and
  word), key cap, buttons, copy-as-command block, dialog shell (two widths),
  typed-confirmation field, virtualised table with cursor, sparkline,
  breadcrumb, toast, skeleton, error, unsupported and empty states.
- Both themes, following the system's colour scheme and reduced motion; fonts
  and a glyph subset bundled.
- A gallery page of every component and state, the base of the visual tests.

## Plan

- Part of #187 (the umbrella).
- Depends on: #189 (spike Effect UI with the actor list, actor detail and live
  tail), #188 (a design pass that makes the UI better than the mocks).
- Map items: C41 (`research/console-functionality.md`).
- Guide sections: "The frame"; "Status and glyphs (both hosts, C41)"; "Focus and
  Esc" (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-99-light-theme.png`,
  `web-140-keys-glyphs.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Visual tests of the gallery against the design's baselines in both themes; axe
  clean.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
