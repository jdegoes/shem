---
id: 194
title: "Console web: component library and themes"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916, 922, 924]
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

- The design ticket's components on Effect UI: status chip (glyph and
  word), key cap, buttons, copy-as-command block, dialog shell (two widths),
  typed-confirmation field, virtualised table with cursor, sparkline,
  breadcrumb, toast, skeleton, error, unsupported and empty states.
- Both themes, following the system's colour scheme and reduced motion; fonts
  and a glyph subset bundled.
- A gallery page of every component and state, the base of the visual tests.
- The web host's components, on Effect UI's `effect/ui/html` and, where it fits,
  its headless `effect/ui/kit`; the terminal's set is #338.

## Plan

- After #189 and #188. Step 2 of the map's "Order to build".
- Part of #187 (the umbrella). Terminal counterpart: #338.
- Depends on: #189 (the package on Effect UI and the first slice on both hosts),
  #188 (a design pass that makes the UI better than the mocks).
- Map items: C41 (`research/console-functionality.md`).
- Guide sections: "The frame"; "Status and glyphs (both hosts, C41)"; "Focus and
  Esc" (`research/console-interaction-guide.md`).
- Reference shots (`console/mocks/shots/`): `web-99-light-theme.png`,
  `web-140-keys-glyphs.png`.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/components.test.ts`: Play tests of each component's
  update and view (the table's cursor, the typed-confirmation field, the toast's
  hold), and (`Story.check`: a short budget under `npm test`, the full one under
  `npm run properties`) that each status renders glyph and word.
- **Integration:** `test/integration/gallery.test.ts` (this ticket's file; #188
  adds its `describe("design baselines")`): the gallery, served by the web
  backend over #331's throwaway `shem dev` SQLite app, renders every component
  and state; the fonts and the glyph subset come from the bundle, and no
  request leaves loopback.
- **System:** `test/system/web/gallery.walk.ts`: Playwright visual tests of the
  gallery against the design's baselines in both themes, with
  `prefers-color-scheme` and `prefers-reduced-motion` emulated (no animation
  under reduced motion); keyboard focus reaches every component in order; an
  axe pass (`@axe-core/playwright`) with no violation.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-30: a first part landed, ahead of #188, so later screens are built
  on the real look rather than restyled: the design tokens of the mocks' kit
  (`src/core/tokens.ts`: both themes' colours, the type scale, spacing,
  radii, the focus ring, and one status table giving each status a word, a
  glyph on each host and a tone); the web's stylesheet written from them
  (`src/web/style.ts`, served as `/console.css`, following
  `prefers-color-scheme` and `prefers-reduced-motion`); the kit's fonts in
  `src/web/fonts/` with their licences, served by the backend; and the
  first slice's list, detail and tail styled on both hosts, the terminal
  drawing each tone by palette index and the web glyphs `✗ ⑂ ⏸` as
  `✘ ↪ ‖` (decision 924, provisional). Tests: `test/unit/tokens.test.ts`
  (the table complete for both themes, every status with a glyph and a
  colour on both hosts, AA contrast of the pairs used, the stylesheet's
  fonts and classes); the web walk runs axe in dark and light and checks the
  faces come from the bundle with no request off loopback; the TUI frames
  check the palette indices and the terminal's glyphs. Still open: the
  glyph subset (the web still names system faces through `local()` for
  `✗ ⑂ ⏸`), the components, the gallery and its visual tests, and #188's
  design pass.
- 2026-12-30: two fixes after the coordinator's review of that part. The
  detail's headline sets the type's name in the display serif and the key,
  an identifier, in mono (`faceOf` and the `identifier` step of the type
  scale); the terminal has one face, so it keeps the line as it was. The key
  hints are the kit's key cap (`keyCap` in the tokens): on the web the
  status bar lists the focused screen's keys as `kbd` chips with muted
  labels, and the terminal's key bar draws each key bold and its label
  muted, as the mocks' frames do. Tests: two more in
  `test/unit/tokens.test.ts` (identifiers on the mono token; the key cap
  from the tokens, at AA in both themes), the walk checks the headline's
  faces and the status bar's key caps (axe in both themes), and the TUI
  frames check the bold keys and muted labels.
