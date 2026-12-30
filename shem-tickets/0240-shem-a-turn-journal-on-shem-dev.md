---
id: 240
title: "Shem: a turn journal on `shem dev` (S1, first step)"
state: open
kind: feature
area: [core, provider-memory, provider-sqlite]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [496, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

The console's history, scrubber, diffs, retry, rewind, What-if, defects by cause
and export-as-test read a journal of turns Shem does not keep. The map builds it
first on `shem dev` (SQLite, and memory until a reload), on by default, its
format provisional (step 3).

## Expected

- **An entry per turn** (S1): the input message (id, kind, sender, handle), the
  result (`ok`, or `defect` with its error), the outputs, the snapshot after
  (whole or an invertible diff), the Schema fingerprint the snapshot carries
  (its `schemas`), the invocation's idempotency key, the start time and the
  duration, and for each request sent under a derived key its `sent` time
  exactly as the host stamped it (`internal/host.ts:632`), never a commit or
  display time (decision 826). The revision (S17) joins the entry when #258
  lands; until then the entry has none.
- **Written** in the same store write as the snapshot, behind the output gate,
  keyed by turn, so a refused rerun never journals twice. A defect stores no
  snapshot: it is journaled on its own, under the turn it tried to be, in the
  step that handles the crash and before the actor's next input, so the
  journal's order is the actor's. A failed journal write loses the entry and
  changes no state. A forced removal that crashes is journaled in the same step
  (input `Remove`, result `defect`, no snapshot).
- **Where:** on by default on `shem dev` over SQLite and on the memory provider,
  where it lasts until the next reload; the format is provisional until #241
  settles it.
- **Read** by `shem history` (today exit 5 off Golem, ticket 69), its route and
  its MCP tool, behind the inspection gate (decision 496).

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Gains with (works without, and adds what each brings when it lands): #248
  (the served state Schema the fingerprint names), #258 (the revision in each
  entry).
- Step 3 of the map's "Order to build" (the developer's loop on `shem dev`):
  first of the Shem capabilities; after decision 915, beside #189.
- Unblocks (needed by, or a gain for): #198, #201, #203, #205, #207, #214, #219,
  #225, #226, #277, #270 (its history, a gain: decision 916), and on the
  terminal #344, #346, #348, #349, #351, #358, #363, #369, #370; in Shem, #241,
  #242, #245, #246, #250.
- Map items: S1 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/journal.ts`, owned here; #241 adds a "settled
  format" section): on memory, an entry is written in its turn's transaction
  (a turn that does not commit leaves none); replaying the entries reproduces
  the snapshot; a defect is journaled under the turn it tried to be, before the
  actor's next input; a crashed `Remove` has its entry in the same step; each
  `sent` time equals the host's stamp; a failed journal write changes no state.
- **Integration** (`code/shem/test/cli-history.ts`, which exists, extended with
  a "journal on shem dev" section): on a real `shem dev` SQLite app the test
  starts, `shem history`, its route and its MCP tool answer the same entries;
  the journal survives a restart of `shem dev`; on memory it lasts until a
  reload, as documented.
- **Property** (`code/shem/test/properties/journal.ts`, with its `:fast` variant
  under `npm test`): generated turn sequences (every input kind, `ok` and
  `defect`, with and without outputs, whole snapshot and diff, crashed
  removals) replay to the stored snapshot, with a coverage check over those
  classes.
- **Stay green:** `properties/delivery`, `properties/consistency`,
  `properties/crashes` and `properties/receipts`.
- **Gains:** the revision in each entry is tested by #258's `revision.ts`
  ("journal" section) when it lands.
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app: a `describe("turn journal (#240)")` block in #205's
  `code/shem-console/test/system/web/history.walk.ts` (Playwright over `shem
  console --web`) and in #349's
  `code/shem-console/test/system/tui/history.frames.ts` (Bun under a pty),
  landing with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.
