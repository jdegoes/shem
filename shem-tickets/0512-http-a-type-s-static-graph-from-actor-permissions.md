---
id: 512
title: "HTTP: a type's static graph, the actors and functions it may call"
state: closed
kind: feature
area: [core, http, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem]
assignee: agent-a19f
created: 2027-01-01
updated: 2027-01-01
decisions: [496, 784, 1181]
resolution: fixed
closed_by: agent-a19f
---

## Problem

The console's Graph tab (ticket 207, C18, guide §4.5) has two views:
this actor's neighbours (the calls it holds, the callers it serves, its
outbox targets, all from `inspect`) and the static graph of its type,
from `Actor.permissions` (the actors and functions its type may call).
Shem serves no route for the second. The console cannot read a module's
definitions itself.

So the Graph tab shows the actor's neighbours, and says on screen that
the type's static graph is not served (ticket 207's degraded state).

## Expected

- A read-only inspection route, behind the `inspection` verifier
  (decision 496), that answers the types and functions a type may call
  from its definition, waking no actor. A shape to propose, for example
  `GET /<actor>?permissions`.

## Plan

- Part of #187 (the umbrella). Serves ticket 207's Graph tab.
- Test files are proposed names: `code/shem/test/http-permissions.test.ts`.

## Done when

- The route answers a type's permissions on every provider, tested; the
  guide and the website document it.
- Ticket 207's Graph tab draws the static graph (its `describe("static
  graph")` lands).

## Log

- 2027-01-01: built (agent-a19f). `GET /<actor>?permissions` serves
  `{actor, ...Actor.permissions(impl)}` of the hosted implementation,
  read through `implementationOf` as ticket 511's modes are (decision
  1181): the functions and actor types it may call and create and the
  core capabilities it uses, each sorted and once. It is the static
  graph, with no keys. Tests: `test/type-permissions.ts` (memory: a
  hand-written oracle, planted twins refused, a recording provider
  asked only `implementationOf`, the refusals),
  `test/properties/type-permissions.ts` (the full product of counts,
  the core capability, four places a request sits, repeats and order,
  864 shapes with coverage), `test/type-permissions-mutants.mjs` (five
  mutants and a self-test; the mutants are the fail-first evidence),
  the gate's route class in `test/inspection-gate.ts` and Golem's
  `scripts/inspection-gate.mjs`, Cluster's `test/ticket512.ts`,
  Cloudflare's `test/ticket512-permissions.mjs` and Golem's
  `scripts/permissions.mjs` against the app's new actor `graphy`. The
  Shem side is done; the Graph tab that draws it is ticket 207's.
- 2027-01-01: closed (agent-a19f). Golem's live rows passed on a
  throwaway server under the suite and Golem locks: permissions.mjs,
  spend.mjs and modes.mjs, 8 ok, 0 not ok. The server log is kept at
  `/Users/john/.tmp/agent-a19-logs/evidence/512-513-golem-server.log.gz`
  and the run's output at
  `/Users/john/.tmp/agent-a19-logs/evidence/512-513-golem-live.log`.
  Core's npm test and properties passed at 24c426675 (1439 and 243).
