---
id: 255
title: "Shem: remove an actor (S14)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Forks cannot be deleted: Shem has no removal. The map says "To decide".

## Expected

- **Removal's semantics decided** with John (the map: "To decide"), then built:
  - what the removed actor's key does after (refused, or a fresh actor on next
    use);
  - what happens to its open calls (each caller hears an end, never silence),
    its timers, its outbox and held inputs;
  - whether its journal is kept (for audit) or removed with it.
- **First use:** deleting a fork (C30), which is held and has no reach.
- A route, CLI command and MCP tool, behind the write role.

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Step 5 of the map's "Order to build".
- Unblocks (needed by, or a gain for): #211, and on the terminal #355.
- Map items: S14 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/remove.ts`): on memory, a removed actor's key is
  refused or recreated as decided; every open caller hears an end; its timers
  never fire after the removal.
- **Integration:** `code/shem/test/cli-remove.ts`, on a real `shem dev` SQLite
  app the test starts; per provider, `code/shem-cluster/test/remove.ts`,
  `code/shem-cloudflare/test/remove.mjs` and `scripts/remove.mjs` in
  `code/shem-golem/test.sh`'s `shared` part, each starting its own throwaway
  server.
- **Property** (`code/shem/test/properties/remove.ts`): generated sequences of
  create, call, timer and remove per key keep the decided law, with coverage
  over sequence shapes.
- **Stay green:** `properties/lifetimes` and `properties/retention`.
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app: a `describe("remove (#255)")` block in #211's
  `code/shem-console/test/system/web/fork.walk.ts` (Playwright over `shem
  console --web`) and in #355's
  `code/shem-console/test/system/tui/fork.frames.ts` (Bun under a pty), landing
  with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
