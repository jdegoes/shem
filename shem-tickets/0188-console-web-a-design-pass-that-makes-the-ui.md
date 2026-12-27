---
id: 188
title: "Console web: a design pass that makes the UI better than the mocks"
state: open
kind: feature
area: [console-web]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784, 793]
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
  folded in.
- Visual baselines from the design and the component gallery, not from the mock
  shots.

## Plan

- Part of #187 (the umbrella).
- Map items: C41 (`research/console-functionality.md`).
- Guide sections: "The frame"; "Status and glyphs (both hosts, C41)"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- The usability test of the five Flows is run and its findings folded in; the
  design is reviewed by John and logged in DECISIONS.md; the component library
  implements it.
