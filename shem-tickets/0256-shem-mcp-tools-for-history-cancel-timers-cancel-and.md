---
id: 256
title: "Shem: MCP tools for history, cancel, timers cancel and rollback (S15)"
state: open
kind: feature
area: [core, harness]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [750, 755, 758, 760, 784]
resolution: null
closed_by: null
---

## Problem

`shem mcp` has `list`, `describe`, `actors`, `inspect`, `calls` and `events`,
and with `--allow-writes` `call`, `trigger`, `create`, `submit` and `attach`,
but none for history, cancel, timers cancel or rollback. The console's own
commands are the CLI ticket's.

## Expected

- Each missing tool, with documented JSON (ticket 80's rule).

## Plan

- Part of #187 (the umbrella).
- Map items: S15 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Laws tested on the MCP server: each tool answers as its CLI command.
- The Shem guide and the website document it, with its route, CLI and MCP tool.
