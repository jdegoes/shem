---
id: 56
title: "shem serve runs an application as a local server"
state: open
kind: feature
area: [core, http, provider-sqlite, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
---

## Problem

In process, an application lives only as long as one `shem` command. On
`ShemProvider.memory` what `create`, `submit` and `trigger` leave ends with
the process, and on a persistent store a timer (`trigger --at`) fires only
while some process runs the application (the CLI QA of 2026-12-16;
guides/cli.md). Every surveyed platform has a local server (`golem server
run`, `temporal server start-dev`, `wrangler dev`, `convex dev`;
research/shem-cli-landscape.md, Patterns 1).

## Expected

`shem serve` serves the module's `Http.handler` on a port until stopped, on a
persistent SQLite store by default, so every other command reaches it with
`--url` (or a `--target`, ticket 78), keys and receipts outlive commands, and
timers fire. Memory, SQLite and Cluster have no platform to deploy to: `serve`
(in a container if need be) is their deploy story, and the docs say so.

## Plan

- Options: `--port <n>` (default 8787; 0 picks a free port), `--host`,
  `--store <file>` (default `.shem/store.db` beside the nearest package.json),
  `--memory` (no store, said on start), `--ports-file <f>` written atomically
  once listening (a readiness signal, as Golem's), and `--provider` once
  ticket 57 lands.
- Built on `Cli.app` without a provider (ticket 57) so `serve` supplies
  `ShemProvider.persistent` over `ShemProvider.sqliteStore`; until then, the
  module's own Layer is used and `--store` is refused for it.
- Node's `http` server around the handler, with an abort signal per request
  (as test/cli.ts's adapter); the same `-H` verification hooks are out of
  scope (a deployment verifies; `serve` is local).
- SIGINT and SIGTERM close the listener, interrupt open calls and close the
  Layer's scope (the provider's documented lifetime); exit 0.
- Startup line on stderr: the URL, the store, the provider; `--json` prints it
  as one JSON line on stdout for scripts.

## Done when

- `test/cli.ts` (or a new `test/cli-serve.ts`): serve on port 0 with a ports
  file; `create` then `call` the printed key across two commands; `submit |
  attach`; a `trigger --at` a second ahead fires while serving; SIGTERM exits
  0 and a second `serve` over the same store answers the created key.
- The guide's command-line section and guides/cli.md document `serve`, and the
  memory note (QA item 6) points at it.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
