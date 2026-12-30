---
id: 243
title: "Shem: repair an actor whose snapshot does not decode (S2r)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [760, 762, 770, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

An unreadable actor can only be fixed by a provider write that swaps its stored
snapshot, byte-exact against the old one, for a node encoded with the current
Schemas, which must decode strictly first.

## Expected

- **The write** (S2r): for an actor that is not hosted because its snapshot
  does not decode, a provider write that swaps the stored snapshot, byte-exact
  (`Store.swap`), for its node (root state, modes, machines' remembered values)
  encoded and fingerprinted with the current Schemas, which must decode
  strictly before the swap, against the digest of the snapshot the preview read
  (`--expect-digest`, decision 760).
- **What it keeps:** the routes (`outgoing`, `incoming`, counters) unchanged;
  the node's call slots, `serving` and any handles a mode holds equal to the
  stored ones, only their values re-encoded. Messages dropped while it was
  unreadable stay gone (their callers heard `Unavailable`); the actor is hosted
  again on its next use.
- **A rerun** (decision 762): the digest has changed, so it compares the stored
  snapshot with the one it would write: byte-equal answers `{"repaired": true}`
  ("Already repaired") with no swap; otherwise it is refused with the stored
  digest.
- **Where** (decision 770): wherever state persists. SQLite and Cluster have
  `Store.swap`; Cloudflare and Golem each get their own operation. Memory has
  no repair (nothing survives a reload, so nothing is unreadable): its route
  answers that it does not serve repair.

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Step 5 of the map's "Order to build" (with S2); after #248.
- Unblocks (needed by, or a gain for): #213, and on the terminal #357.
- Depends on: #248 (serve an implementation's state Schema).
- Map items: S2r (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/repair.ts`), on the SQLite store, since memory has
  no repair (decision 770): with a store file the test writes holding a snapshot
  that does not decode, refused unless the stored bytes match the expected
  digest; refused unless the new node decodes strictly; refused when a call
  slot, `serving` or a mode's handle differs; the routes carried over; after a
  repair the actor decodes and serves; a byte-equal rerun answers
  `{"repaired": true}` without a swap. On memory, the route answers that repair
  is not served.
- **Integration:** `code/shem/test/cli-repair.ts`, on a real `shem dev` SQLite
  app with an actor whose snapshot no longer decodes (its Schema changed under
  it); per provider, `code/shem-cluster/test/repair.ts`,
  `code/shem-cloudflare/test/repair.mjs` and `scripts/repair.mjs` in
  `code/shem-golem/test.sh`'s `shared` part, each starting its own throwaway
  server.
- **Property** (`code/shem/test/properties/repair.ts`, over the SQLite store):
  generated corruptions (truncated, an older Schema, foreign bytes) and
  candidate nodes: accepted exactly when the bytes match and the node decodes
  strictly with its machinery equal, with coverage over both.
- **Stay green:** `properties/consistency` and `properties/crashes`.
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app: a `describe("repair (#243)")` block in #213's
  `code/shem-console/test/system/web/repair.walk.ts` (Playwright over `shem
  console --web`) and in #357's
  `code/shem-console/test/system/tui/repair.frames.ts` (Bun under a pty),
  landing with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
