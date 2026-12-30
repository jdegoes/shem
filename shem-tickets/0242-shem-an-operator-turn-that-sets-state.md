---
id: 242
title: "Shem: an operator turn that sets state (S2)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [758, 760, 762, 780, 784, 818, 915, 916]
resolution: null
closed_by: null
---

## Problem

Edit needs an input carrying a root state, the turn it expects and a message id
(derived from the actor, the expected turn and the diff's digest, decision 760),
delivered like any input, refused when the actor has moved past the expected
turn (decision 758), answered from the journal when run again (decision 762).

## Expected

- **The input:** an operator turn carrying a root state, the turn it expects and
  a message id, delivered like any input (at least once). The console derives
  the id from the actor, the expected turn and a digest of the diff (decision
  760).
- **Its turn:** refused unless the actor is at the expected turn (decision
  758); the state decoded strictly with the state Schema (no excess keys) and
  its encode round-trip checked; the one handle rule (a handle is live while it
  is in the actor's current `serving` or `calls`: the new state keeps every
  live handle the current state holds, may drop one no longer live, and adds
  only live ones); the root state replaced and nothing else (mode, machines,
  calls, timers and outbox untouched); nothing sent; the turn advanced; who,
  why and the diff journaled; atomic like every turn.
- **A rerun** (decisions 762 and 780): the message id is the write's
  idempotency key in the actor's table of calls by key, kept with its end (who,
  when, the turn it stored) in the commit of its turn.
  - Within W, that table's window (evicted by count, with a byte bound, not by
    time), the same write is answered with the first's answer, naming its
    author and time ("Already done by john at 10:44:12: turn 42"), never
    applied again.
  - After W with no journal, the key is gone and the expected turn refuses it:
    the stale refusal names every turn stored since the one it expected ("turns
    42–43 stored since (42 is likely your earlier write)").
  - With the journal (#240), the earlier write is found by its id and answered
    with no time limit.
- **The same-write law:** the same actor, expected turn and diff digest give the
  same message id, so they are one write; another diff at the same expected
  turn is another write, refused as stale once the first has stored.

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Step 5 of the map's "Order to build"; after #240 and #248.
- Unblocks (needed by, or a gain for): #212, #266, and on the terminal #356; in
  Shem, #244.
- Depends on: #240 (a turn journal on `shem dev`), #248 (serve an
  implementation's state Schema).
- Map items: S2 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/set-state.ts`): on memory, refused past the
  expected turn; strict decode and round-trip; each case of the handle rule
  (keep every live handle, drop a dead one, add only live ones); the machinery
  untouched; within W a rerun answered with its author and time and not
  reapplied; past W (the window evicted by count in the test) refused as stale,
  naming the turns stored since; with the journal, answered past W; the
  same-write law.
- **Integration:** `code/shem/test/cli-set-state.ts`, on a real `shem dev`
  SQLite app the test starts: the route, CLI and MCP tool keep the same laws;
  per provider, `code/shem-cluster/test/set-state.ts`,
  `code/shem-cloudflare/test/set-state.mjs` and `scripts/set-state.mjs` in
  `code/shem-golem/test.sh`'s `shared` part, each starting its own throwaway
  server.
- **Property** (`code/shem/test/properties/set-state.ts`): generated states
  (handles, nesting, arrays, unions), racing edits at one expected turn, and
  reruns before and after the window's eviction: exactly one write applies,
  the others are refused or answered, and none applies twice, with a coverage
  check over state shapes and rerun timings.
- **Stay green:** `properties/delivery`, `properties/consistency`,
  `properties/receipts` and `properties/providers`.
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app: a `describe("set state (#242)")` block in #212's
  `code/shem-console/test/system/web/edit-state.walk.ts` (Playwright over `shem
  console --web`) and in #356's
  `code/shem-console/test/system/tui/edit.frames.ts` (Bun under a pty), landing
  with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
