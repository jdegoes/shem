---
id: 2
title: "Golem's router drops idempotency keys, interruption and sent elements"
state: open
kind: bug
area: [provider-golem, http]
assignee: main-18
created: 2026-12-10
updated: 2026-12-10
decisions: [391]
resolution: null
closed_by: null
---

## Problem

Outside callers through Golem's HTTP router cannot pass their own
idempotency key, interrupt an invocation, or send elements (website
`providers/golem.md`, "Through the router"; the table in
`providers/index.md`).

## Expected

Through the router, keys, interruption and sent elements reach the
actor, as through `Http.handler`.

## Plan

Carry the key and interruption through the router's request, and sent
elements through a route the agent can read.

## Done when

`test.sh` checks a router call with a key (deduplicated), an
interruption (heard by the actor) and sent elements; the docs' caution
and table row are updated.
