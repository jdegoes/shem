---
id: 459
title: "Shem: serve an actor type's method names and payload schemas, read-only, on every provider"
state: closed
kind: feature
area: [core, http, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: agent-459
created: 2026-12-31
updated: 2026-12-31
decisions: [967, 1064, 1065, 1200]
resolution: fixed
closed_by: agent-459
---

## Problem

The console's Invoke is the most common write, and it cannot open on an
existing actor. `c` on a list's rows or on an actor's detail says "Shem
serves no list of `type`'s methods yet; shem call does it" (decision
967, `copy.writes.noMethods`). A running Shem serves no route that names
an actor type's methods or the Schemas of their arguments and results.
No ticket owned this: a search of the tickets for "methods" and "method
list" found only closed ones (15, 64, 208 and 340).

What exists: `shem schema --openapi` (ticket 61) prints an OpenAPI
document whose paths name each type's methods (`/counter/{key}/add`),
built from the application's definitions on the CLI's side. A
connection's console has no such document from the server it talks to.

## Expected

- Per actor type, a running Shem serves its methods: each method's
  name, its argument's JSON Schema and its result's JSON Schema, with
  Shem's annotations (handles marked, as ticket 248 marks them in state
  Schemas).
- Read-only: reading it never wakes an actor. A route, a CLI command and
  an MCP tool, served alike on memory, SQLite, Cluster, Cloudflare and
  Golem.
- Built from the same definitions as `shem schema --openapi`, so the two
  never disagree.

## Plan

- Shem core first: the route and its Schema, then each provider serves
  it.
- The console (decision 1200): its capability map probes the route.
  Where it is served, `c` opens Invoke's dialog on an existing actor,
  with the method picked and its argument edited against the Schema.
  Where it is not, `c` keeps its note. The console's side is its own
  ticket, filed once this lands.
- Related: tickets 61, 208 and 248 (state Schemas, the same JSON Schema
  shape), 359 (the terminal's Invoke and New actor); decision 967.

## Done when

- Unit: on memory, the served methods equal the definitions' methods,
  with each Schema round-tripping. A planted twin that drops a method
  fails. The read wakes no actor.
- Integration: on a real `shem dev` SQLite app the test starts (route,
  CLI, MCP tool), and per provider in its own suite, each starting its
  own throwaway server.
- Property: generated method sets (none, one, many; arguments of each
  Schema shape to a bounded depth) agree with `shem schema --openapi`'s
  paths, with coverage over the shapes.
- The guide and the website's HTTP reference name the route.

## Log

- 2026-12-31: filed by the console lead at the coordinator's request.
  Nothing in the tickets owned the method list, and Invoke depends on
  it.
- 2026-12-31: built (agent-459). `GET /<actor>?methods` on every router
  behind the inspection gate (decision 1064), its body `methodsBody` in
  `internal/openapi.ts`, from the `jsonSchemaOf` `Http.openApi` uses;
  `shem methods` and the MCP tool `methods` (decision 1065). Tests:
  `test/methods.ts` (memory: the definitions' methods, each Schema
  round-tripping, planted twins refused, a recording provider asked
  nothing), `test/cli-methods.ts` (route, CLI and MCP tool on `shem
  dev` over SQLite), `test/properties/methods.ts` (method sets none,
  one, many; every Schema shape of `desc.ts`, depth 3; plain, emits,
  receives; with coverage, against `Http.openApi`'s paths), the gate's
  route class in `test/inspection-gate.ts` and Golem's
  `scripts/inspection-gate.mjs` (each with its mutant), Cluster's
  `test/ticket459.ts`, Cloudflare's `test/ticket459-methods.mjs` and
  Golem's `scripts/methods.mjs` in `test.sh`'s shared part. Handles are
  not marked: no Shem JSON Schema marks them yet (ticket 248 owns it).
  Golem's check is written; its run waits on the suite lock, and the
  ticket closes when it passes. The console's side is its own ticket.
- 2026-12-31: closed (agent-459). Golem's `scripts/methods.mjs` on a
  throwaway server under the suite lock, at 784b53567: route, gate,
  reads-only and CLI all ok, exit 0. The server log is kept at
  `/Users/john/.tmp/agent-459/server.log.gz`.
