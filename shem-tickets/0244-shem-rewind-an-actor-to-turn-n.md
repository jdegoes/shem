---
id: 244
title: "Shem: rewind an actor to turn N (S3)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [762, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Rewind is S2 with the root state from turn N's journal entry; the turn advances
and history is kept; on Golem the targets are per snapshot inside an invocation
(inherent).

## Expected

- **Rewind** (S3) is S2 (#242) with the root state taken from turn N's journal
  entry, under S2's handle rule.
- **The turn advances**; history is kept, never truncated; the machinery stays
  as it is, so idempotency keys, emitted counters and open calls keep their
  laws. "Undo" is a rewind to the turn before.
- **A rerun** answers the first's answer, from the journal (S1) or within W
  from the store, and is otherwise refused as stale (decision 762).
- **On Golem** it uses S2, not Golem's revert (which truncates the oplog);
  there a target exists per invocation (one snapshot each), not per turn, and a
  turn whose body Golem omitted is no target.

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Step 5 of the map's "Order to build"; after #242.
- Unblocks (needed by, or a gain for): #210, #266, and on the terminal #354.
- Depends on: #242 (an operator turn that sets state).
- Map items: S3 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/rewind.ts`): on memory, the turn advances; history
  is kept; the root state equals turn N's entry; the machinery is untouched; the
  handle rule refuses a target that drops a live handle; a rerun is answered as
  S2's, within W and from the journal.
- **Integration:** `code/shem/test/cli-rewind.ts`, on a real `shem dev` SQLite
  app the test starts; per provider, `code/shem-cluster/test/rewind.ts`,
  `code/shem-cloudflare/test/rewind.mjs` and `scripts/rewind.mjs` in
  `code/shem-golem/test.sh`'s `shared` part (targets per invocation, the oplog
  not truncated), each starting its own throwaway server.
- **Property** (`code/shem/test/properties/rewind.ts`): generated histories and
  targets N: the state after a rewind to N equals the state after turn N, the
  machinery is unchanged, and a repeated rewind with one id applies once, with
  coverage over history shapes.
- **Stay green:** `properties/delivery`, `properties/consistency`,
  `properties/receipts` and `properties/providers`.
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app: a `describe("rewind (#244)")` block in #210's
  `code/shem-console/test/system/web/rewind.walk.ts` (Playwright over `shem
  console --web`) and in #354's
  `code/shem-console/test/system/tui/rewind.frames.ts` (Bun under a pty),
  landing with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
