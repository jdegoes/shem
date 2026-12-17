---
id: 65
title: "shem actors lists an actor type's live actors"
state: open
kind: feature
area: [core, http, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
---

## Problem

`shem list` shows definitions only. There is no way to see which actors of a
type exist, though every workflow platform lists instances (`golem agent
list`, `temporal workflow list`, `restate invocations list`;
research/shem-cli-landscape.md, Patterns 2). No provider offers enumeration of
actor ids today.

## Expected

`shem actors <actor> [--json] [--limit n] [--after cursor]` lists the live
actors of a type: key, created when, last active, mode, paged. A new route
(decision 495 allows routes where they make sense), `GET /<actor>` or `POST
/<actor>/list`, serves it on every router.

## Plan

- A provider capability `list(actorType, page)`: memory (its system), SQLite
  and Cluster (store queries), Golem (REST `workers/find`, as
  scripts/update-agents.mjs uses, filtered to `Shem<D>` agents), Cloudflare
  (Durable Objects cannot be enumerated: an index object per actor type,
  written on creation and removal, or a documented limit if the index's cost
  is not worth it; decide in the ticket).
- Whether listing is allowed to anonymous HTTP callers: decision 487 keeps
  routers from listing an application's API to anonymous callers, so the route
  needs a verifier or an opt-in (`Http.handler(..., { admin: verifier })`).
  Settle with John.

## Done when

- The provider property suite checks the listing on every provider;
  test/cli.ts checks the command.
- Documented in guides/cli.md and guides/http.md, with Cloudflare's index (or
  limit) in the Providers overview.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
