---
id: 512
title: "HTTP: a type's static graph, the actors and functions it may call"
state: open
kind: feature
area: [core, http]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: [496, 784]
resolution: null
closed_by: null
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
