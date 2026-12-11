---
id: 13
title: "Deploying new code while work is in flight has no story"
state: open
kind: feature
area: [core, docs]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: []
resolution: null
closed_by: null
---

## Problem

Neither the guide nor the website says what happens to open invocations
and stored snapshots when actor or function code changes (Schemas,
handlers). Every reader in the market research and cold reads asked
about it.

## Expected

A documented, tested story: what survives a deploy, how a snapshot whose
Schema changed is read, and how in-flight calls are handled.

## Plan

Design first (semantics), then implement and test on every provider.

## Done when

The guide and website document it, with tests on each provider.

## Log

- 2026-12-10: A case for this ticket (decision 400): on Effect Cluster a
  call's record is now opened by its caller before the invocation is
  sent, and an element finding no record is dropped. A non-submitted call
  in flight while runners move from the previous version to this one has
  no record, so its later elements would be dropped.
- 2026-12-10: A case for this ticket (decision 407): Golem keeps an agent
  on the code revision it was created with. Ticket 26's fix (a router
  call's end goes to its inbox, not to the router's promise) holds for
  every actor agent created by the new code; an agent created before it
  still completes the router's promise and can hang as ticket 26 did,
  until it is updated to the new revision.
