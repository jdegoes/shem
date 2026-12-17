---
id: 57
title: "Run one application on a chosen provider (--provider)"
state: open
kind: feature
area: [core, provider-memory, provider-sqlite, provider-cloudflare, provider-golem, docs, tests]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
---

## Problem

`Cli.app(definitions, layer)` takes a Layer that already includes its
provider, so an application is tied to one provider and checking a behaviour
on another means writing another module. Differences between providers are
bugs (code/AGENTS.md), and a coding agent checking one needs to run the same
call on each. John accepted changing the module's shape for this (decision
495).

## Expected

An application module can leave the provider out: `Cli.app(definitions,
implementations)`, where `implementations` provides every listed actor type
and function given a `ShemProvider`. Commands take `--provider
memory|sqlite[:file]|cloudflare-local|golem-local` (default memory in process,
sqlite for `serve`), and a module that does include its provider keeps working
(`--provider` is then refused).

## Plan

- Types: a second `Cli.app` form whose Layer requires `ShemProvider` (and
  nothing else); `App` records which form. Keep the compile-time check that
  every definition is implemented.
- memory and sqlite: provide `ShemProvider.memory`, or `persistent` over
  `sqliteStore(file)` (default `.shem/store.db`).
- cloudflare-local: bundle the module into a Worker entry (`host({ actors,
  functions })`, as ticket 75 generates) and run it on Miniflare with the
  binding `SHEM` to `ShemActor`, compatibility date and flags as
  shem-cloudflare's tests; requests go to Miniflare's fetch. Packaged from
  what shem-cloudflare's tests do (test/miniflare-temp.mjs).
- golem-local: start a throwaway local Golem server (shem-golem's
  scripts/golem-server.mjs), build and deploy the generated component (ticket
  76), call its router. Slow (tens of seconds): say so, and reuse a server
  given by `--golem-server <url>`.
- Cluster is not offered at first (it needs runner processes); say so.
- `$SHEM_PROVIDER` as the fallback, and package.json's `"shem": {"provider"}`.

## Done when

- A test app with the provider left out runs `call`, `create`, `submit |
  attach` and `trigger` on memory and sqlite in test/cli.ts, and on
  cloudflare-local in shem-cloudflare's tests; golem-local in shem-golem's
  test.sh.
- Type tests: a provider-less Layer missing an implementation does not
  compile; one with a provider plus `--provider` is refused at run time with
  exit 2.
- The guide and guides/cli.md document both module forms and `--provider`,
  with each provider's limits.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
