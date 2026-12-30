---
id: 254
title: "Shem: hold and resume an actor (S13)"
state: blocked
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [739, 747, 749, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

Hold keeps an actor's inputs undelivered until resumed, letting the signals of
an operator's own invocation pass, with each provider's bound on a caller's
first wait (decisions 739, 747, 749).

## Expected

- **Hold** (S13): a held actor keeps its inputs undelivered until resumed; on
  resume they are delivered in the order they arrived.
- **What passes:** operator inputs (S2 to S4) and the signals of an operator's
  own invocation (the answers to its requests, its `ended`), as its opening
  input did, or a retry on a held actor would stall at its first answer. They
  are not held inputs: they are delivered as they come. Every other input
  waits.
- **The caller's first wait,** per provider (G:992-1008): on memory and SQLite
  no bound today, so a held call waits until resume and nothing is dropped
  (whether to bound it is to decide); on Cluster 37 s, after which the held
  input is dropped in the same step as its caller is answered `Unavailable`
  `NotStarted` with `ran: false`, and never delivered; on Cloudflare 60 s,
  answered with `ran: true`, since the Worker cannot tell whether the object
  opened the call; on Golem a sent call waits unbounded, and a call stopped
  while its caller's inbox was made answers 503 with `ran` from whether it was
  sent.
- **Inputs with no waiting caller** (triggers) wait for the resume.
- **To decide** with John: timers that fall due while held (shown queued,
  provisionally), and whether a hold survives a deploy's move.

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Step 5 of the map's "Order to build".
- Unblocks (needed by, or a gain for): #211, #215, #217, #266, and on the
  terminal #355, #359, #361; in Shem, #246.
- Map items: S13 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/hold.ts`): on memory, held inputs are delivered in
  arrival order on resume; operator inputs and an operator invocation's own
  signals pass the hold as they come; a held call waits until resume, with no
  bound and nothing dropped; a trigger waits for the resume.
- **Integration:** `code/shem/test/cli-hold.ts`, on a real `shem dev` SQLite app
  the test starts (no bound, as on memory); per provider, each with its bound,
  `code/shem-cluster/test/hold.ts` (37 s, `ran: false`, the input never
  delivered), `code/shem-cloudflare/test/hold.mjs` (60 s, `ran: true`) and
  `scripts/hold.mjs` in `code/shem-golem/test.sh`'s `shared` part (unbounded
  once sent), each starting its own throwaway server and shortening the bound
  where the provider lets the test set it.
- **Property** (`code/shem/test/properties/hold.ts`): generated interleavings of
  ordinary inputs, operator inputs and an operator invocation's signals, with
  hold and resume points: the held inputs are delivered after the resume in
  their arrival order, the passing ones as they come in theirs, nothing is lost
  or delivered twice, and on a provider with a bound a dropped input is never
  delivered and its caller is answered, with coverage over interleaving shapes.
- **Stay green:** `properties/arrivals` and `properties/stream-order`.
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app: a `describe("hold and resume (#254)")` block in #217's
  `code/shem-console/test/system/web/hold.walk.ts` (Playwright over `shem
  console --web`) and in #361's
  `code/shem-console/test/system/tui/hold.frames.ts` (Bun under a pty), landing
  with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
