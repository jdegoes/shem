---
id: 236
title: "Console web: accessibility (C41)"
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

Status is glyph and word, never colour alone; focus is visible and `Esc` returns
it where it was; toasts and progress are announced; the light theme is a full
theme. C41 asks for WCAG AA.

## Expected

- WCAG AA (the version to log as a decision) on every screen in both themes,
  with names on every control and reduced motion honoured.

## Plan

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

- axe on every screen, a keyboard-only walk, and a test pass with VoiceOver and
  NVDA.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
