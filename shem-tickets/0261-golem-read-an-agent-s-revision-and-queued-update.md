---
id: 261
title: "Golem: read an agent's revision and queued update without an inspect"
state: open
kind: feature
area: [provider-golem]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [514, 784, 915, 916]
resolution: null
closed_by: null
---

## Problem

On Golem an `inspect` applies a queued update first (decision 514), so S9 and
the detail's warning need the agent's component revision and any queued update
from Golem's metadata. The map marks this "to confirm".

Ticket 93 reads a component's current deployment revision from a host call
(G47); this builds on it.

## Expected

- **Golem's metadata read** (for S9, #250, and the detail's warning): an agent's
  component revision and any queued update, read without an `inspect`, since
  an `inspect` applies a queued update first (decision 514).
- **Confirmed** on the suite's throwaway Golem server that Golem serves both;
  read in the provider, or the Golem bug packaged for John with its diagnostics
  (never sent by an agent). It builds on ticket 93's host call (G47).

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Before step 5 of the map's "Order to build" (S9, #250, needs it); after ticket
  93.
- Unblocks (needed by, or a gain for): #202, #250, and on the terminal #347.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (the setup part, no server: `code/shem-golem/test.sh`'s
  `setup`):
  `scripts/revision-read-parse.mjs` checks the provider's reading of recorded
  metadata answers (a revision, a queued update, none) and that it issues no
  inspect.
- **Integration:** `scripts/revision-read.mjs` in `code/shem-golem/test.sh`'s
  `shared` part, against the throwaway Golem server the suite starts: an agent
  with a queued update reads its revision and the update, and the read applies
  no update (the agent's revision is unchanged after it).
- **Property:** the same script over a bounded generated set of agents (each
  revision, a queued update or none): the read never changes the agent's
  revision, with coverage over both classes.
- Golem's answer confirmed there, or the Golem bug packaged for John.
- **System:** the console end to end over the real stack, on the Golem suite's
  throwaway server (`code/shem-golem/test.sh`'s `shared` part): a
  `describe("Golem revision (#261)")` block in #202's
  `code/shem-console/test/system/web/actor-detail.walk.ts` (Playwright over
  `shem console --web`) and in #347's
  `code/shem-console/test/system/tui/detail.frames.ts` (Bun under a pty),
  landing with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
