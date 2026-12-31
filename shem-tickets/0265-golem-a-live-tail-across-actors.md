---
id: 265
title: "Golem: a live tail across actors"
state: open
kind: feature
area: [provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-31
decisions: [391, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Golem's tail is per actor (`--golem`).

The map's "What each provider gives without new capabilities" marks it a gap
(decision 391 treats a provider difference as a bug).

## Expected

- The gap closed, or documented as inherent in the provider-differences doc.

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Not a numbered step of the map's "Order to build": a gain for step 2's live
  tail, per actor on Golem without it.
- Unblocks (needed by, or a gain for): #221, and on the terminal #365.
- Guide sections: "States every screen handles"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (the setup part, no server: `code/shem-golem/test.sh`'s
  `setup`): `scripts/events-across-parse.mjs` checks the provider's merge of
  recorded per-agent streams: each event once, its actor named, in order
  per actor.
- **Integration:** `scripts/events-across.mjs` in `code/shem-golem/test.sh`'s
  `shared` part, against the throwaway Golem server the suite starts: `shem
  events` with no actor streams the turns of several agents, each event with its
  actor.
- **Property:** the same script over a bounded generated set of turns across
  agents: each event arrives once, in order per actor, with coverage over
  interleavings.
- **The console's capability:** a `describe("Golem tail (#265)")` block in
  #197's `code/shem-console/test/integration/capabilities.test.ts`, landing
  once #197 exists: the per-actor state is gone, or kept as inherent and
  documented.
- **System:** the console end to end over the real stack, on the Golem suite's
  throwaway server (`code/shem-golem/test.sh`'s `shared` part): a
  `describe("Golem tail (#265)")` block in #221's
  `code/shem-console/test/system/web/events.walk.ts` (Playwright over `shem
  console --web`) and in #365's
  `code/shem-console/test/system/tui/events.frames.ts` (Bun under a pty),
  landing with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-31: ticket 404: the stream carries one `init` for each
  creation, whoever makes it (memory and SQLite now do, decision 1000);
  a check of it joins this ticket's integration test.
