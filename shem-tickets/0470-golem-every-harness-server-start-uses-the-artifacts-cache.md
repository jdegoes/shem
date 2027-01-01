---
id: 470
title: "Golem: every harness server start uses the built-in artifacts cache, so none waits on a download"
state: open
kind: bug
area: [harness, provider-golem, tests]
assignee: unassigned
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: null
closed_by: null
---

## Problem

A new Golem server downloads its built-in artifacts (eight `.wasm`
files) into its data directory as it starts. Only `parallel.mjs` points
its servers at a shared cache: it fetches the artifacts once into
`/private/tmp/shem-golem-artifacts-<golem version>` and passes that as
`SHEM_GOLEM_ARTIFACTS`. Every other start (`per-part.mjs`,
`golem-server.mjs` run directly, and the live files that start their
own servers) downloads them again from the network.

Ticket 392's landing (2026-12-31, main 3b884f0ee) lost a mid-call run
this way. Its server, started by `golem-server.mjs` alone under the
suite lock at load 27, had cached six of the eight artifacts when its
120 s start bound ran out. No check ran ("the server was not ready
within 120000 ms: no ports file"; the failed run is kept in
`/private/tmp/shem-golem-failed/2027-01-01T00-12-34-058Z-63970`). The
Golem README already names a download under load as a cause of failed
starts ("failed while downloading built-in artifact
'typescript_tools'").

## Fix

Every harness start uses the cache `parallel.mjs` uses. When
`SHEM_GOLEM_ARTIFACTS` is unset, `golem-server.mjs` defaults it to that
same path, with the name built in one shared place for both scripts.
Its existing rules then apply: a cache that holds the artifacts is
copied in before the server starts, and an empty cache is filled from
the first server once it is ready. The live files that start servers
without `golem-server.mjs` take the same default. The start bound is
unchanged.

## Check

A check, in the setup part, with a mutant that drops the default:

- the path `parallel.mjs` uses and the default `golem-server.mjs` uses
  are the same;
- a start with a filled cache copies the artifacts in, and its server
  downloads none (its log has no "Downloading built-in artifact"
  line);
- every script that starts `golem server` does so through the shared
  default (a source guard).
