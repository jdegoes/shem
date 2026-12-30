---
id: 251
title: "Shem: server-side queries over actors and calls (S10)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [502, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

`actors` and `calls` filtered by status, mode, version and state paths, paged;
listing stays an admin path (decision 502).

## Expected

- **Queries** (S10): `actors` and `calls` filtered on the server by status,
  mode, version and state paths, with their combinations, in a filter syntax of
  Shem's own; the console translates its query language (#199) to it.
- **Paged** with a cursor that stays stable while actors change.
- **Listing stays an admin path** (decision 502), behind the inspection gate.
- **Cost:** where a provider has no index (Golem, Cloudflare), a filter is a
  scan, and the route says so, for C11's cost notice.

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Not a numbered step of the map's "Order to build": a gain for step 2's lists,
  which load all to act without it.
- Unblocks (needed by, or a gain for): #199, #200, #201, #219, and on the
  terminal #345, #346, #363.
- Map items: S10 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/actor-query.ts`): on memory, a filtered page equals
  the client-side filter of the full list; paging is stable while actors change.
- **Integration:** `code/shem/test/cli-actor-query.ts`, on a real `shem dev`
  SQLite app the test starts; per provider,
  `code/shem-cluster/test/actor-query.ts`,
  `code/shem-cloudflare/test/actor-query.mjs` and `scripts/actor-query.mjs` in
  `code/shem-golem/test.sh`'s `shared` part, each starting its own throwaway
  server.
- **Property** (`code/shem/test/properties/actor-query.ts`): generated filters
  (status, mode, version, state paths and their combinations) over generated
  populations: the pages concatenated equal the filter of the full list, with
  coverage over filter shapes.
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app: a `describe("server-side query (#251)")` block in #200's
  `code/shem-console/test/system/web/actors-list.walk.ts` (Playwright over `shem
  console --web`) and in #345's
  `code/shem-console/test/system/tui/actors.frames.ts` (Bun under a pty),
  landing with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
