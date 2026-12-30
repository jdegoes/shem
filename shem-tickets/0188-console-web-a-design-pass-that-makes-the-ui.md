---
id: 188
title: "Console web: a design pass that makes the UI better than the mocks"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 793, 915, 916]
resolution: null
closed_by: null
---

## Problem

Decisions 784 and 793 say the mocks are good enough as mocks and the real
console's UI and UX must be better. Thirty critic rounds fixed the mock's worst
problems but left known ones (three dialog widths, the overlap in `web-31`,
wrapped hints) and never tested it with users.

## Expected

- A design, made by a designer with the mocks and the critics' round findings as
  input, covering the frame, lists, the actor detail, dialogs and the agent
  panel at desktop and narrow widths, in both themes.
- A short usability test of the five G-UI Flows with operators, its findings
  folded in (a follow-up outside Done when, in the Log; decision 916).
- Visual baselines from the design and the component gallery, not from the mock
  shots.
- The design is for the web host on Effect UI (`effect/ui/html`); the terminal
  host takes its tokens and status rules (#338).

## Plan

- After #189; before the screens. Step 2 of the map's "Order to build" starts on
  its design.
- Part of #187 (the umbrella). Terminal counterpart: #338.
- Map items: C41 (`research/console-functionality.md`).
- Guide sections: "The frame"; "Status and glyphs (both hosts, C41)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit:** `test/unit/design-tokens.test.ts`: every status has its glyph and
  word (C41); each colour pair meets WCAG AA contrast in both themes; every
  token the gallery uses is defined in both themes.
- **Integration:** a `describe("design baselines")` block in #194's
  `test/integration/gallery.test.ts`: the gallery, served by the web backend
  over #331's throwaway `shem dev` SQLite app, renders every component in both
  themes from live data without a missing copy key.
- **System:** `test/system/web/visual.walk.ts` (this ticket's file): Playwright
  visual tests of the gallery, the frame, a list, the actor detail, a dialog and
  the agent panel against the design's baselines, in both themes at 1440, 1024
  and 800px, with the baselines from the design, not the mock shots; an axe
  pass (`@axe-core/playwright`) with no violation on each.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-30: follow-ups kept out of Done when, which lists automated tests
  only (decision 916): a short usability test of the five G-UI Flows with
  operators, its findings folded into the design; John's review of the design,
  logged in DECISIONS.md.
