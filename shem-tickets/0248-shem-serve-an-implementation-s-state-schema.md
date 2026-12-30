---
id: 248
title: "Shem: serve an implementation's state Schema (S7)"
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

State, Edit, Invoke and Repair need the state Schema as JSON Schema with Shem's
annotations (handles marked) and its fingerprint.

## Expected

- **The Schema** (S7): each implementation's state Schema served as JSON
  Schema, with Shem's annotations and handles marked, per actor type, with its
  fingerprint (the one the snapshot's `schemas` carries).
- **Read-only:** reading it never wakes an actor; behind the inspection gate
  (decision 496); a route, CLI command and MCP tool.

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Step 5 of the map's "Order to build" (S7 comes after S2 to S6 there, but #242
  and #243 need it first, so it lands before them).
- Unblocks (needed by, or a gain for): #203, #205, #212, #215, and on the
  terminal #348, #349, #356, #359; in Shem, #242, #243, #260.
- Map items: S7 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/state-schema.ts`): on memory, the fingerprint
  changes exactly when the Schema does; handles are marked; the JSON Schema
  round-trips; the read wakes no actor.
- **Integration:** `code/shem/test/cli-state-schema.ts` (owned here; #260 adds a
  "derived values" section), on a real `shem dev` SQLite app the test starts
  (route, CLI, MCP tool); per provider,
  `code/shem-cluster/test/state-schema.ts`,
  `code/shem-cloudflare/test/state-schema.mjs` and `scripts/state-schema.mjs` in
  `code/shem-golem/test.sh`'s `shared` part, each starting its own throwaway
  server.
- **Property** (`code/shem/test/properties/state-schema.ts`): generated Schemas
  (structs, unions, arrays, optional fields, handles, recursion to a bounded
  depth) and edits that change them or not: the fingerprint differs exactly
  when the Schema does, with coverage over Schema shapes.
- **Stay green:** `properties/schemas`.
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app: a `describe("state Schema (#248)")` block in #203's
  `code/shem-console/test/system/web/state-tab.walk.ts` (Playwright over `shem
  console --web`) and in #348's
  `code/shem-console/test/system/tui/state.frames.ts` (Bun under a pty), landing
  with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
