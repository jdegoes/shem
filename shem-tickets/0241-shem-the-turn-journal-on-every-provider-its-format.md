---
id: 241
title: "Shem: the turn journal on every provider, its format settled (S1)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [496, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

After the developer's loop, S1's format is decided with John and the journal is
kept on every provider with its retention and cost stated (step 5).

It reopens ticket 69 (`shem history`, where kept), and John confirms the
decision 496 point the map raises.

## Expected

- **S1 on every provider**, with #240's entry and its laws:
  - Cluster: in the shared SQLite store, in the same write as the snapshot;
  - Cloudflare: in the object's storage, in the same transaction as the
    snapshot;
  - Golem: from its oplog, natively (`history`); a turn whose body Golem
    omitted is no rewind target, and whether a crashed turn's error is readable
    there is confirmed on the suite's throwaway server, or packaged as a Golem
    bug for John (never sent by an agent).
- **The format settled** with John and documented, the revision (S17) in every
  entry.
- **Opt-in with a retention** (a count and a byte bound) wherever it is not
  native, on by default for `shem dev` over SQLite and memory as #240 has it;
  its cost per provider stated (a write per turn, and its bytes).
- **Decision 496's point** confirmed by John: a journal the application chooses
  is its own data, not a copy of the provider's metadata. It reopens ticket 69.

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Step 5 of the map's "Order to build" (semantics decided with John); after #240
  and #258.
- Unblocks (needed by, or a gain for): #204, #205, #206, #214, and on the
  terminal #348, #349, #350, #358.
- Depends on: #240 (a turn journal on `shem dev`), #258 (serve each actor's code
  revision: the settled format carries it).
- Map items: S1 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/journal-format.ts`, owned here): the settled format
  encodes and decodes every entry kind; retention drops entries past its bound
  and never the newest; #240's `journal.ts` gains a "settled format" section
  that runs its laws on memory under that format.
- **Integration:** `code/shem/test/cli-history.ts` gains a "settled format"
  section (SQLite through `shem dev`); per provider,
  `code/shem-cluster/test/journal.ts`, `code/shem-cloudflare/test/journal.mjs`
  (on Miniflare) and `scripts/journal.mjs` in `code/shem-golem/test.sh`'s
  `shared` part (from the oplog), each starting its own throwaway server: #240's
  laws, retention and the documented cost.
- **Property**, one part per package, each against the same entry model:
  `code/shem/test/properties/journal.ts` extended (memory and SQLite),
  `code/shem-cluster/test/properties-journal.ts` and
  `code/shem-cloudflare/test/properties-journal.mjs`: generated turn sequences
  give the model's entries on that provider, with coverage over entry kinds;
  Golem's run in `scripts/journal.mjs` over a bounded generated set.
- **Stay green:** `properties/delivery`, `properties/consistency`,
  `properties/retention` and each provider's delivery and consistency
  properties.
- **System:** the console end to end over the real stack, on each provider the
  ticket names (a throwaway `shem dev` SQLite app, and Cluster's, Cloudflare's
  and Golem's throwaway servers in their own suites): a `describe("journal
  format (#241)")` block in #205's
  `code/shem-console/test/system/web/history.walk.ts` (Playwright over `shem
  console --web`) and in #349's
  `code/shem-console/test/system/tui/history.frames.ts` (Bun under a pty),
  landing with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
