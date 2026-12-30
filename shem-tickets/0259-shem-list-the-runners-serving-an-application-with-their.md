---
id: 259
title: "Shem: list the runners serving an application, with their leases (for C47)"
state: blocked
kind: feature
area: [core, provider-cluster, provider-sqlite, provider-memory]
assignee: unassigned
created: 2026-12-27
updated: 2026-12-30
decisions: [784, 799, 819, 915, 916]
resolution: null
closed_by: null
---

## Problem

C47 shows each runner's process, protocol, running revision and last lease
renewal. S17 gives only the revision; no route lists runners or their leases,
and the map has no S-number for it.

## Expected

- **A route, CLI command and MCP tool** listing the runners where the
  application owns them, with an S-number added to the map:
  - memory and SQLite (`shem dev`, `shem serve`): one runner, the serving
    process (host and pid, protocol in-process or HTTP, its running revision
    from #258);
  - Cluster over one SQLite file (decision 799: one node): each registered
    runner with its identity (process id, that process's start time, its
    namespace; decision 819), its protocol, its running revision (#258), its
    last renewal, and the shards and actors it holds, so Runners can open them;
  - Cloudflare and Golem: "the provider's", no process of the application's.
- **Gone, by decision 819:** a runner in another process of the same namespace
  reads gone exactly when no process has its id or the process with its id
  started at another time; a runner of another namespace or with no identity is
  judged by the time rule, past the runners' lease (15 s by default). No runner
  reads gone because its process is slow.

## Plan

- Part of #187 (the umbrella).
- Test files are proposed names. Each is added to its package's
  `test/manifest.json` (`test`, a property file there as its `:fast` variant,
  and `properties`); a Golem check is a `scripts/<name>.mjs` run in
  `code/shem-golem/test.sh`'s `shared` part, on the throwaway server the suite
  starts (never an outside server).
- Not a numbered step of the map's "Order to build" (C47 is not in it); needed
  by Runners. The map's and the guide's "a runner whose lease is older than 10 s
  reads gone" names the caller's lease (`CALLER_LEASE`); on Cluster over one
  file a runner is judged by decision 819 instead, and those texts were amended
  to it on 2026-12-30.
- Unblocks (needed by, or a gain for): #234, and on the terminal #376.
- Mock reference: `console/mocks/web/app.js` over `console/mocks/fixture.js`
  (open `console/mocks/web/index.html` from disk; the mock chip opens its screen
  index); it is the reference for behaviour, not final pixels (decision 784).

## Done when

- **Unit** (`code/shem/test/runners.ts`): on memory, one runner listed, the
  serving process, with its protocol and running revision.
- **Integration:** `code/shem/test/cli-runners.ts`, on a real `shem dev` SQLite
  app the test starts: one runner, its process and revision;
  `code/shem-cluster/test/runners.ts`, on one SQLite file the test makes: two
  runners in one process and one in a second process, listed with their
  identities, shards and actors; a killed second process's runner reads gone
  exactly when no process has its id and start time; a runner without identity
  reads gone past the runners' lease (the test sets a short lease); a stalled
  file makes no runner read gone; `code/shem-cloudflare/test/runners.mjs` and
  `scripts/runners.mjs` in `code/shem-golem/test.sh`'s `shared` part answer "the
  provider's".
- **Property** (`code/shem-cluster/test/properties-runners.ts`): generated
  start, stop, kill and stall schedules of runners on one file: the listing
  equals decision 819's judgement over the same schedule, with coverage over
  schedule shapes.
- **System:** the console end to end over the real stack, on a throwaway `shem
  dev` SQLite app and a throwaway two-runner Cluster app over one SQLite file: a
  `describe("runners (#259)")` block in #234's
  `code/shem-console/test/system/web/runners.walk.ts` (Playwright over `shem
  console --web`) and in #376's
  `code/shem-console/test/system/tui/runners.frames.ts` (Bun under a pty),
  landing with this ticket or with the console ticket, whichever comes second.
- **Docs:** the Shem guide (`code/shem/src/shem/README.md`) documents it, with
  its route, CLI and MCP tool and its laws; the website (`code/shem-website`)
  has its example and its laws, and the website's `npm test` (build and link
  check) passes.

## Log

- 2026-12-27: blocked on John deciding its semantics (the map's "New Shem
  capabilities": each needs its semantics decided with John before its shape).
