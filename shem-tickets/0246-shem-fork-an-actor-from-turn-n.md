---
id: 246
title: "Shem: fork an actor from turn N (S5)"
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

A fork is a new actor of the same type under a fresh `create:` key with the
source's constructor argument and turn N's root state, no mode, machines, calls,
serving, outbox or timers, held from birth (S13); dead handles are kept. Its
isolation from its source's peers is still to decide.

## Expected

- **The fork** (S5): a new actor of the same type under a fresh `create:` key,
  with the source's constructor argument and the root state at turn N; no mode
  (a mode that is only data may be copied), no machines, calls, serving, outbox
  or timers.
- **Dead handles** in that state are kept as data and listed (its `serving` and
  `calls` start empty, and S2's rule allows dead handles); nothing can answer
  them.
- **Its creation** does not run `on.start`: a new creation path in the engine.
  Its journal starts with a fork entry naming the source and the turn. It is
  held from birth (S13, #254). It is not Golem's fork, which copies pending
  invocations and promises. A fork of a singleton is unreachable by peers.
- **Peer isolation, to decide** with John: calls to peers held until released
  one by one, peers reached through stubs, or resume refused while the reach
  includes a function. Until then the console asks for the typed key on any
  resume whose reach is not empty (C30).

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Step 5 of the map's "Order to build"; after #240 and #254.
- Unblocks (needed by, or a gain for): #211, #266, and on the terminal #355.
- Depends on: #240 (a turn journal on `shem dev`), #254 (hold and resume an
  actor).
- Map items: S5 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/fork.ts`): on memory, the fork shares no machinery
  with its source; its handles are dead and listed; it starts held; it has a
  fresh `create:` key, the source's constructor argument and turn N's root
  state; `on.start` does not run; its journal opens with the fork entry.
- **Integration:** `code/shem/test/cli-fork.ts`, on a real `shem dev` SQLite app
  the test starts; per provider, `code/shem-cluster/test/fork.ts`,
  `code/shem-cloudflare/test/fork.mjs` and `scripts/fork.mjs` in
  `code/shem-golem/test.sh`'s `shared` part, each starting its own throwaway
  server.
- **Property** (`code/shem/test/properties/fork.ts`): generated sources (modes,
  machines, open calls, timers, outbox) and turns N: the fork holds none of the
  machinery and its state equals turn N's, with coverage over source shapes.
- **Stay green:** `properties/lifetimes` and `properties/consistency`.
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app: a `describe("fork (#246)")` block in #211's
  `code/shem-console/test/system/web/fork.walk.ts` (Playwright over `shem
  console --web`) and in #355's
  `code/shem-console/test/system/tui/fork.frames.ts` (Bun under a pty), landing
  with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
