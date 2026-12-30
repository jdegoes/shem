---
id: 267
title: "Console: the `shem console` commands and their MCP tools"
state: open
kind: feature
area: [console, harness, console-tui]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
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
them all). Every command either host (web or terminal) prints must run.

## Expected

- Each command and tool with documented JSON output.

## Plan

- Part of #187 (the umbrella).
- After #189 (the package on Effect UI and the first slice on both hosts); needs
  #190, #266 and #331. Each command lands with the capability and screen it
  drives, in the map's "Order to build".
- Depends on: #190 (domain Schemas, the Shem client, commands, queries and the
  copy catalogue), #266 (the job service, `shem console serve`), #331 (the
  throwaway `shem dev` fixture and its `commands.test.ts`).
- Gains with (works without, and adds what each brings when it lands): #256 (MCP
  tools for history, cancel, timers cancel and rollback).
- Map items: C37 (`research/console-functionality.md`).
- Guide sections: "Conventions" (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

All in `code/shem-console`, run by its `npm test`; file names proposed.
`Story.check` and `Story.explore` run a short budget under `npm test` and the
full one under `npm run properties`.

- **Unit** (`test/unit/cli-commands.test.ts`, owned here): each command's
  arguments and flags parse to the core command a dialog would run; its JSON
  output matches its Schema; every untrusted value in a printed command is
  shell-quoted (decision 916); `Story.check` over generated arguments.
- **Integration:** a `describe("shem console commands (#267)")` block in #331's
  `test/integration/commands.test.ts`, against the throwaway `shem dev` SQLite
  app: every command and `console.*` MCP tool either host prints runs and does
  what its dialog said; a write off a terminal refuses without `--yes`. A
  command whose Shem capability has not landed exits 5 with its "unsupported"
  message, asserted until that capability's ticket lands and turns it into the
  write.
- **System**, on #330's harness, since the dialogs come later:
  `test/system/web/core-copy-command.walk.ts` and
  `test/system/tui/core-copy-command.frames.ts`: the command copied (`y`) from
  the harness view is the one the integration test runs. The dialog frame
  (#208, #352) extends them to its dialogs.
- The Shem guide (`code/shem/src/shem/README.md`) and the website document it,
  per AGENTS.md.
