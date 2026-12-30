---
id: 236
title: "Console web: accessibility (C41)"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Status is glyph and word, never colour alone; focus is visible and `Esc` returns
it where it was; toasts and progress are announced; the light theme is a full
theme. C41 asks for WCAG AA.

## Expected

- WCAG AA (the version to log as a decision) on every screen in both themes,
  with names on every control and reduced motion honoured.
- Built on Effect UI: the view in `src/web/` (`effect/ui/html`, served by `shem
  console --web`); its Logic, Commands and Queries in the host-free core
  (`src/core/`), shared with the terminal's #341.

## Plan

- After #189; needs #194 and #195. Step 2 of the map's "Order to build" (C41):
  every screen is held to it as it lands.
- Terminal counterpart: #341.
- Part of #187 (the umbrella).
- Depends on: #194 (component library and themes), #195 (the frame).
- Use cases it serves (`research/shem-ui-use-cases.md`), run end to end by #269:
  55.
- Map items: C41 (`research/console-functionality.md`).
- Guide sections: "Status and glyphs (both hosts, C41)"; "Focus and Esc"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`test/unit/`): `accessibility.test.ts` (pure: status always rendered
  as glyph and word; every control has a name; contrast of both themes' tokens
  at WCAG AA, 4.5:1 for text, rose and gold included).
- **Integration** (`test/integration/`, the real Shem client through the core
  and the web backend, against #331's throwaway `shem dev` SQLite app with the
  sample shop): `accessibility.test.ts`: toasts and job progress from real
  writes against the throwaway app reach the live region, throttled.
- **System** (`test/system/web/`, Playwright over the real `shem console --web`,
  keyboard only): `accessibility.walk.ts`: axe (`@axe-core/playwright`) on every
  screen and open dialog in both themes with no violation at AA; a keyboard-only
  walk where `Esc` returns focus where it was and every control is reached;
  reduced motion honoured (no animation under `prefers-reduced-motion`). Use
  case 55 runs end to end in #269.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
- All under `npm test` in `code/shem-console`.

## Log

- 2026-12-30: a manual pass with VoiceOver and NVDA is a follow-up after the
  automated checks pass, recorded here when done; it is not a Done when item
  (decision 916).
