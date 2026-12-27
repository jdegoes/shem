---
id: 267
title: "Console: the `shem console` commands and their MCP tools"
state: open
kind: feature
area: [console, harness]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-27
decisions: [784]
resolution: null
closed_by: null
---

## Problem

The map's CLI part: `shem console` (the TUI), `--web`, `serve`, `jobs`, `job`
(`retry`, `continue`, `abort`, `resend`, `edit`, `rewind`, `call`, `hold`,
`resume`, `skip`, with `--query` or `--keys`, `--again`, `--yes`), `history
import`, one console command per operator write (`retry`, `edit`, `rewind`,
`fork`, `repair`, `interrupt`, `hold`, `resume`), and `cancel`, `rollback`,
`what-if`, `export-test`, `audit`, `checks`, `query` and `tape`, each with its
`console.*` MCP tool (`console.timers.cancel` among them; the map's S15 lists
them all). Every command the web UI prints must run.

## Expected

- Each command and tool with documented JSON output.

## Plan

- Part of #187 (the umbrella).
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue), #266 (the job service, `shem console serve`).
- Gains with (works without, and adds what each brings when it lands): #256 (MCP
  tools for history, cancel, timers cancel and rollback).
- Map items: C37 (`research/console-functionality.md`).
- Guide sections: "Conventions" (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- Each command lands with the capability it drives; the commands check runs
  every command and tool the UI prints against a real server.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
