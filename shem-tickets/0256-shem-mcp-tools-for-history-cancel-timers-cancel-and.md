---
id: 256
title: "Shem: MCP tools for history, cancel, timers cancel and rollback (S15)"
state: open
kind: feature
area: [core, harness]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [750, 755, 758, 760, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

`shem mcp` has `list`, `describe`, `actors`, `inspect`, `calls` and `events`,
and with `--allow-writes` `call`, `trigger`, `create`, `submit` and `attach`,
but none for history, cancel, timers cancel or rollback. The console's own
commands are the CLI ticket's.

## Expected

- **The missing tools** (S15): `history`, `cancel`, `timers cancel` and
  `rollback` in `shem mcp`, each taking its CLI command's arguments and
  answering its documented `--json` output (ticket 80's rule).
- **Writes behind `--allow-writes`:** `cancel`, `timers cancel` and `rollback`
  are refused without it; `history` is a read.
- The console's own commands and `console.*` tools are #267's.

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Step 5 of the map's "Order to build" (with the writes' capabilities).
- Unblocks (needed by, or a gain for): #208, #267, and on the terminal #352.
- Map items: S15 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/mcp-tools.ts`): each new tool's JSON matches its
  documented Schema (ticket 80's rule); a write tool without `--allow-writes`
  is refused.
- **Integration:** `code/shem/test/cli-mcp.ts`, which exists, extended with a
  "history, cancel, timers cancel, rollback" section, on a real `shem dev`
  SQLite app the test starts: each tool answers as its CLI command; per provider
  over `--url`, `code/shem-cluster/test/mcp-tools.ts`,
  `code/shem-cloudflare/test/ticket62-mcp.mjs` (extended) and
  `scripts/mcp-tools.mjs` in `code/shem-golem/test.sh`'s `shared` part, each
  starting its own throwaway server.
- **Property** (`code/shem/test/properties/mcp-tools.ts`): generated arguments
  for each tool: the tool's answer equals the CLI's `--json` answer, with
  coverage over each tool's argument classes.
- **System:** the console does not call these tools, so a `shem` CLI end to end:
  `code/shem/test/e2e-mcp-tools.ts` starts a throwaway `shem dev` SQLite app and
  `shem mcp`, drives each new tool from an MCP client over stdio, and checks its
  effect with `shem history`, `shem inspect` and `shem timers`.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.
