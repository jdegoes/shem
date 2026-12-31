---
id: 250
title: "Shem: actor status, with the code revision (S9)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-31
decisions: [784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Overview, Actors and checks need each actor's status (`unreadable`, `defect` or
`ok`; held, activity and pending inputs as their own fields) and its current
code revision (on Golem from Golem's metadata without an `inspect`), which also
confirms a job's canary.

## Expected

- **Status** (S9) per actor: `unreadable`, `defect` or `ok`, with activity,
  held or not, pending inputs where the provider knows them, and inputs waiting
  behind a turn the store keeps refusing (an operator write to such an actor
  warns that it queues behind them), served on `actors` and `inspect`.
- **`defect` needs a source:** the host's `transport.defect` is a string channel
  shared with protocol reports, so it cannot be one. This ticket writes a
  structured defect record (actor, turn, signal, method or path, error,
  revision) from `crashed()` beside the snapshot; the journal (#240) is the
  other source where it is kept. On Golem and Cloudflare that record is a write
  per defect, and reading status is a scan (C11).
- **The revision** (S17, #258) of the last stored turn and of the latest
  attempt, and each actor's current code revision per provider (on Golem from
  the agent's component revision in Golem's metadata, without an `inspect`,
  #261), which confirms a job's canary.
- **Reading it never wakes or updates an actor.**

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Step 5 of the map's "Order to build"; after #240, #258 and #261.
- Unblocks (needed by, or a gain for): #198, #200, #202, #225, #226, #266, #277,
  and on the terminal #344, #345, #347, #369, #370.
- Gains with (works without, and adds what each brings when it lands): #240
  (the journal, a source of `defect` beside the defect record this ticket
  writes), #258 (the revision fields), #261 (Golem's revision without an
  inspect).
- Map items: S9 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/status.ts`): on memory, status matches inspect; the
  defect record is written beside the snapshot by `crashed()`; reading never
  wakes or updates an actor; held, activity and pending inputs are their own
  fields.
- **Integration:** `code/shem/test/cli-status.ts`, on a real `shem dev` SQLite
  app the test starts; per provider, `code/shem-cluster/test/status.ts`,
  `code/shem-cloudflare/test/status.mjs` and `scripts/status.mjs` in
  `code/shem-golem/test.sh`'s `shared` part (its revision from Golem's metadata
  once #261 lands), each starting its own throwaway server.
- **Property** (`code/shem/test/properties/status.ts`): generated actors
  (unreadable, defect, ok; held or not; pending inputs or not): the status
  equals the one inspect implies, and the store's digest is unchanged by the
  read, with coverage over every combination.
- **Gains:** the revision fields are tested in #258's `revision.ts` ("status"
  section) when it lands.
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app: a `describe("status (#250)")` block in #202's
  `code/shem-console/test/system/web/actor-detail.walk.ts` (Playwright over
  `shem console --web`) and in #347's
  `code/shem-console/test/system/tui/detail.frames.ts` (Bun under a pty),
  landing with this ticket or with the console ticket, whichever comes second.
- **Console, the split's columns:** once status is served, the Actors list
  beside the detail keeps STATUS ahead of TURN. Decision 1014's four split
  columns lack it today, while decision 1016 keeps status in the full list.
  A web walk at 1440 beside the detail shows STATUS, and the hidden-columns
  note no longer names it. It lands with this ticket or with the console
  ticket that renders status, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
- 2026-12-31: the TUI header's defect count matching the actor list joins ticket
  339's `test/integration/tui/frame.test.ts`.
- 2026-12-31: the coordinator, driving ticket 424 on main fb6f057bf at
  1440, saw the split's note "4 columns hidden at this width: status,
  mode, version, open". That is harmless while status is not served; the
  split's STATUS check joins Done when.
