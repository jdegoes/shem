---
id: 253
title: "Shem: a route listing what a provider serves (S12)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2027-01-01
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Every console screen decides what to show from a capability map; Shem has no
route for it.

## Expected

- **A route** (S12), with its CLI command and MCP tool, listing what the
  provider serves: each route or capability of the console's map, served or not,
  with its limits (the map's "What each provider gives without new
  capabilities": for example Cluster's `events` unsupported, with its
  `instead`), the provider's name (for the frame's header, `shop prod ·
  SQLite · v14`), and Shem's version.
- **True by construction:** each provider's answer comes from what its router
  serves, not a hand-kept table.

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Step 5 of the map's "Order to build" (with S7, after S2 to S6).
- Unblocks (needed by, or a gain for): #197 and #195 (the header's provider
  name), and on the terminal #343 and #339.
- Map items: S12 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/capabilities.ts`): memory's answer matches what its
  routes serve (each listed route answers; each unlisted one answers 501).
- **Integration:** `code/shem/test/cli-capabilities.ts`, on a real `shem dev`
  SQLite app the test starts; per provider,
  `code/shem-cluster/test/capabilities.ts`,
  `code/shem-cloudflare/test/capabilities.mjs` and `scripts/capabilities.mjs` in
  `code/shem-golem/test.sh`'s `shared` part, each starting its own throwaway
  server.
- **Property**, one part per package, since the core package runs only memory
  and SQLite: `code/shem/test/properties/capabilities.ts` (memory and SQLite),
  `code/shem-cluster/test/properties-capabilities.ts` and
  `code/shem-cloudflare/test/properties-capabilities.mjs`: every route in the
  union is probed and agrees with the listing, the enumeration checked complete
  against the route union; Golem's in `scripts/capabilities.mjs`.
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app: a `describe("capabilities (#253)")` block in #197's
  `code/shem-console/test/system/web/connect.walk.ts` (Playwright over `shem
  console --web`) and in #343's
  `code/shem-console/test/system/tui/connect.frames.ts` (Bun under a pty),
  landing with this ticket or with the console ticket, whichever comes second.
  With them, the `it.todo` in #225's
  `code/shem-console/test/system/web/deploys.walk.ts` that ticket 475 left:
  a plain `shem dev` connection names its provider, and Deploys says "No
  deployments" for it.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
- 2026-12-30: ticket 406, from building #339, asked for the provider's
  name in the console's header; it is closed as a duplicate, and the name
  joins this route's answer.
