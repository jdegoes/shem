---
id: 258
title: "Shem: serve each actor's code revision (S17)"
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

Deploys, job gates, status and runners need a fingerprint of the deployed
definition (per handler and Schema, with a whole-definition digest) or a version
label, recorded with each stored turn, and a host-level running revision.

## Expected

- **The revision** (S17) of each actor's code: a fingerprint of the deployed
  definition (one per handler and per Schema, so a version's detail can name
  the handlers that changed, with a whole-definition digest over them), or a
  version label the application passes to its provider. Only the fingerprint
  form can check What-if's code (C28).
- **Recorded with each stored turn** (in #240's journal entry where kept, and on
  the snapshot), and served by `inspect` and S9's status.
- **A host-level running revision:** the revision the serving process runs now,
  reported per runner on Cluster; the job gate's source where the provider has
  no deployments (memory, SQLite, Cluster; C24), and a version's "running since"
  there.
- **Times and a "by"** for a deploy only where the provider (Golem, Cloudflare
  `deployments`) or the application's label supplies them.

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- With step 3 of the map's "Order to build": #241 and #250 use it; #270's
  seed gains revisions with it, and needs none at first (decision 916).
- Unblocks (needed by, or a gain for): #195 and #339 (the header's code
  version, from the host-level running revision), #198, #202, #209, #214,
  #225, #226, #234, #270, and on the terminal #344, #347, #353, #358, #369,
  #370, #376; in Shem, #241, #250.
- Map items: S17 (`research/console-functionality.md`).
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/revision.ts`, owned here, with "journal" and
  "status" sections for #240's and #250's revision fields): on memory, the
  revision changes exactly when a handler or Schema does; it is recorded with
  each stored turn; the whole-definition digest and the running revision are
  served.
- **Integration:** `code/shem/test/cli-revision.ts`, on a real `shem dev` SQLite
  app the test starts, reloaded with a changed handler; per provider,
  `code/shem-cluster/test/revision.ts` (a running revision per runner),
  `code/shem-cloudflare/test/revision.mjs` and `scripts/revision.mjs` in
  `code/shem-golem/test.sh`'s `shared` part, each starting its own throwaway
  server.
- **Property** (`code/shem/test/properties/revision.ts`): generated definitions
  and edits (a handler's body, a Schema, an unrelated change): the digest
  differs exactly when a handler or Schema does, with coverage over edit kinds.
- **Stay green:** `properties/deploys`.
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app: a `describe("code revision (#258)")` block in #225's
  `code/shem-console/test/system/web/deploys.walk.ts` (Playwright over `shem
  console --web`) and in #369's
  `code/shem-console/test/system/tui/deploys.frames.ts` (Bun under a pty),
  landing with this ticket or with the console ticket, whichever comes second;
  and a `describe("revision")` in #225's `test/unit/deploys.test.ts`.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
- 2026-12-30: ticket 406, from building #339, asked for the application's
  code version in the console's header; it is closed as a duplicate, since
  the host-level running revision here is that version.
