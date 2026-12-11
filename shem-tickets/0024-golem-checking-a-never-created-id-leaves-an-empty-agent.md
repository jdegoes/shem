---
id: 24
title: "Golem: checking a never-created id leaves an empty agent behind"
state: open
kind: bug
area: [provider-golem, storage]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 404]
resolution: null
closed_by: null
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
