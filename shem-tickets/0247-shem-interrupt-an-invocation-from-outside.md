---
id: 247
title: "Shem: interrupt an invocation from outside (S6)"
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

Interrupting an invocation an actor serves, by its handle, with
`Invocation.cancel`'s answer and law (`{cancelled, end}`), cascading as an
interrupt inside does. Ticket 70 covers a submitted call's receipt only.

## Expected

- **Interrupt from outside** (S6): an invocation an actor serves, interrupted by
  its handle, answering as `Invocation.cancel` does (`{cancelled, end}`):
  `cancelled: true` with an interrupted end when it ended it, `cancelled: false`
  with the end it had when it had already ended.
- **It cascades** as an interrupt inside does: the method's machine and its
  linked calls.
- **A handle left in state** is the application's to clear in `ended`.
- A route, CLI command and MCP tool, behind the inspection gate's write role.
  Ticket 70 covers a submitted call's receipt only.

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Step 5 of the map's "Order to build".
- Unblocks (needed by, or a gain for): #206, #210, #216, and on the terminal
  #350, #354, #360.
- Map items: S6 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/interrupt-outside.ts`): on memory, the answer
  (`{cancelled, end}`) in both cases, and the cascade, match an interrupt from
  inside.
- **Integration:** `code/shem/test/cli-interrupt.ts`, on a real `shem dev`
  SQLite app the test starts; per provider,
  `code/shem-cluster/test/interrupt-outside.ts`,
  `code/shem-cloudflare/test/interrupt-outside.mjs` and
  `scripts/interrupt-outside.mjs` in `code/shem-golem/test.sh`'s `shared` part,
  each starting its own throwaway server.
- **Property** (`code/shem/test/properties/interrupt-outside.ts`): generated
  call trees and interrupt points: an interrupt from outside and one from inside
  give the same answers and cascades, with coverage over tree shapes.
- **Stay green:** `properties/interrupts`.
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app: a `describe("interrupt from outside (#247)")` block in #216's
  `code/shem-console/test/system/web/cancel.walk.ts` (Playwright over `shem
  console --web`) and in #360's
  `code/shem-console/test/system/tui/cancel.frames.ts` (Bun under a pty),
  landing with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
