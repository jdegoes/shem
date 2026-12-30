---
id: 263
title: "Cluster: timers in `inspect`"
state: open
kind: feature
area: [provider-cluster]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [391, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Cluster's `inspect` carries no timers, so the Timers tab is empty there.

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
- Not a numbered step of the map's "Order to build": a gain for step 2's Timers
  tab, empty on Cluster without it.
- Unblocks (needed by, or a gain for): #207, and on the terminal #351.
- Guide sections: "States every screen handles"
  (`research/console-interaction-guide.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem-cluster/test/ticket66.ts`, Cluster's `inspect` test,
  extended with a "timers" section): `inspect` carries each pending timer with
  its due time, as memory's does.
- **Integration:** `code/shem-cluster/test/inspect-timers.ts`: a throwaway
  Cluster app the test starts, with timers set, answers them in `shem inspect
  --url`.
- **Property** (`code/shem-cluster/test/properties-inspect-timers.ts`):
  generated timer sets (set, fired, cancelled, rescheduled): `inspect`'s timers
  equal the model's pending set, with coverage over each kind.
- **The console's capability:** a `describe("Cluster timers (#263)")` block in
  #197's `code/shem-console/test/integration/capabilities.test.ts`, landing
  once #197 exists, run under the console's `npm test`: the Timers tab's
  unsupported state is gone, or kept as inherent and documented.
- **System:** the console end to end over the real stack, on a throwaway Cluster
  app: a `describe("Cluster timers (#263)")` block in #207's
  `code/shem-console/test/system/web/actor-tabs.walk.ts` (Playwright over `shem
  console --web`) and in #351's
  `code/shem-console/test/system/tui/tabs.frames.ts` (Bun under a pty), landing
  with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.
