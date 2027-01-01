---
id: 429
title: "Shem serves a provider's deployments over HTTP (read-only)"
state: open
kind: feature
area: [http, provider-cloudflare, provider-golem, provider-sqlite, provider-memory, provider-cluster]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: [1141]
resolution: null
closed_by: null
---

## Problem

Today Shem lists a provider's deployments only from the command line:
`shem deployments cloudflare|golem --json` reads them through wrangler
or Golem's API (`code/shem/src/shem/cli/deployments.ts`; the shapes
`Deployment` and `DeploymentGolem` are in `cli/outputs.ts`). A client
that holds only a connection, meaning a URL and a token, cannot see
them. One such client is `shem console`'s Deploys screen (ticket 225).
Decision 1141 rejected a console backend that runs the CLI itself.

## Expected

Serve `GET /.shem/deployments` on every provider:

- On Cloudflare and Golem: the deployments newest first, each with its
  id, the time it was created, whether it is current, its message, and
  its versions or revisions. These are the same fields as the CLI's
  JSON.
- On SQLite, memory and Cluster: a definite "no deployments" answer, not
  a 404. That is an empty list with a `kind` saying the provider keeps
  no code versions.
- On a provider that cannot list them in this deployment: 501, with
  `instead` naming the command.

The route is read-only under the connection's token. It never runs a
rollback, and it adds nothing to an actor's journal or oplog.

## Plan

- Part of #187 (the umbrella); unblocks the deployments half of #225.
- Map items: C20 (`research/console-functionality.md`).

## Done when

- **Unit**: each provider's answer shape, including the "no
  deployments" kind and the 501 with `instead`.
- **Integration**: newest first on Cloudflare (Miniflare in
  shem-cloudflare's harness, with the wrangler stub's two deployments)
  and on Golem (a throwaway Golem server that shem-golem's harness
  starts, under `npm run properties`). Also a check that the route is
  GET-only and writes nothing.
- The console's Deploys reads it in place of "not served yet", and
  ticket 225's case for two deployments on Miniflare lands with it,
  with the version detail its `deploys.walk.ts` holds as an `it.todo`.
- The Shem guide (`code/shem/src/shem/README.md`) and the website
  document the route, per AGENTS.md.

## Log

- 2026-12-31: filed by the console's lead from ticket 225's agent's
  text (decision 1141).
