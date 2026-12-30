---
id: 271
title: "Console: documentation in the Shem guide and on the website"
state: open
kind: docs
area: [docs, website, console, console-tui]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

AGENTS.md requires every new piece of public functionality to be documented in
Shem's guide (`code/shem/src/shem/README.md`) and on the website
(`code/shem-website`) in the commit that adds it.

## Expected

- A Console section in the guide and a website page per area (connect, see,
  understand, fix, jobs, agent), screenshots of both hosts (the web and the
  terminal on Bun) taken from the sample application (as the mock's `shoot.mjs`
  does).

## Plan

- Part of #187 (the umbrella).
- After #189; each screen's pages land with its ticket (AGENTS.md), this ticket
  gives the section and the screenshot run.
- Depends on: #267 (the `shem console` commands and their MCP tools), #195 (the
  frame).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- `npm test` in `code/shem-website` passes (its build and link check).
- The screenshot runs (proposed
  `code/shem-console/test/system/web/shots.walk.ts` and
  `test/system/tui/shots.frames.ts`, which the tiers' globs pick up, under the
  package's `npm test` in a check mode) takes every documented screenshot from
  #331's sample shop on both hosts and fails when a page names a screen that no
  longer exists.
