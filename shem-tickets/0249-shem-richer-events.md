---
id: 249
title: "Shem: richer events (S8)"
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

The tail, Graph and live views need a sender on each event, a state-changed
event carrying the turn, and values opted in per type, with redaction.

## Expected

- **Richer events** (S8): a sender on each event; a state-changed event
  carrying the turn, which matches the store; values opted in per type, with
  redaction: a redacted value never leaves the host.
- **On every provider that serves `events`**: memory, SQLite and Cloudflare
  today, Golem per actor; Cluster's part lands with #262, since Cluster serves
  no `events` yet.

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Gains with: #262 (Cluster serves `events`; its rich events land there).
- Not a numbered step of the map's "Order to build": a gain for step 2's live
  views, which work without it.
- Unblocks (needed by, or a gain for): #198, #206, #207, #221, #275, and on the
  terminal #344, #350, #351, #365.
- Map items: S8 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/events-rich.ts`): on memory, each event carries its
  sender; a state change carries its turn, which matches the store; values
  appear only where a type opts in; redacted values never leave.
- **Integration:** `code/shem/test/cli-events.ts`, which exists, extended with a
  "rich events" section: the tail of a real `shem dev` SQLite app through the
  route and `shem events`; per provider,
  `code/shem-cloudflare/test/events-rich.mjs` and `scripts/events-rich.mjs` in
  `code/shem-golem/test.sh`'s `shared` part, each starting its own throwaway
  server; Cluster's with #262.
- **Property** (`code/shem/test/properties/events-rich.ts`, owned here; its
  event model is what #262's Cluster property imports): generated types with
  redaction annotations at every depth, and values: no redacted value appears
  in any serialised event, with coverage over annotation placements.
- **Stay green:** `properties/values`.
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app: a `describe("richer events (#249)")` block in #221's
  `code/shem-console/test/system/web/events.walk.ts` (Playwright over `shem
  console --web`) and in #365's
  `code/shem-console/test/system/tui/events.frames.ts` (Bun under a pty),
  landing with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
