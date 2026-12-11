---
id: 24
title: "Golem: checking a never-created id leaves an empty agent behind"
state: closed
kind: bug
area: [provider-golem, storage]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 404]
resolution: fixed
closed_by: d2f38a3
---

## Problem

Since decision 404, Golem's router and a function's worker ask an
actor's agent whether its id was created (`exists`). Asking makes Golem
create the agent, so a lookup of an id never created leaves an empty
agent behind; an invoke to such an id already did. On memory, SQLite,
Cluster and Cloudflare a lookup stores nothing.

## Expected

Looking up or invoking an id never created leaves nothing behind.

## Plan

Look the id up without addressing its agent: a registry of created ids
(written when an `init` arrives), or Golem's REST API to read an agent's
metadata without creating it; or delete the empty agent after answering,
through `cleanup` (decision 396). Record which, and why.

## Done when

A test looks up and invokes a never-created id, then lists the
component's agents through the REST API and finds none for it; it failed
before.

## Log

- 2026-12-10: fixed, closing it, by the plan's third way: an actor agent
  that holds no actor has itself deleted through `cleanup` (decision
  396), as a helper is, two seconds after the invocation returns. That
  is an agent asked `exists` for a created id never created, one sent a
  wire for such an id (whose caller hears interruption), and one whose
  key is spelled otherwise than its definition spells it (its wires go
  on to the agent that is; it too kept nothing and stayed). Why this
  way: a registry of created ids would be one more agent every lookup
  addresses, and reading metadata through the REST API leaves invokes,
  which address the agent, uncovered; deletion covers lookups and
  invokes alike, from the router, a waiter, a function's worker or
  another actor. It is safe because a created id's key is fresh and its
  `init` is the first wire sent to it, before the id is given to anyone,
  so no creation comes after the deletion. Each actor agent's
  permission card now lets it invoke the reaper (`src/cards.ts`,
  `golem.yaml`). Without `cleanup` the agent stays, as helpers do. Test,
  failing before (each agent `left (Idle)`) and passing after:
  `code/shem-golem/test.sh`'s `never-created-leaves-nothing`, which
  asks Golem's REST API for the agents of the ids never created that
  the suite looked up or called (through a waiter, the router, a
  function's worker, and another component's actor type) and finds
  none.
