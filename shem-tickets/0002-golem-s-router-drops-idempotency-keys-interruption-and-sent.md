---
id: 2
title: "Golem's router drops idempotency keys, interruption and sent elements"
state: closed
kind: bug
area: [provider-golem, http]
assignee: main-18
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 396]
resolution: fixed
closed_by: 4417ea6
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

## Log

- 2026-12-10: Started (agent session on `code/shem-golem`). Root cause: the
  router (`src/shem-golem.ts`) forwarded each request to a `ShemCall` waiter
  by `invoke({ actor, key, method, argument })`, which carries no key, and
  the waiter minted its own; it read the body whole and refused a method
  that receives (400); and a request that disconnects ends the router's
  ephemeral invocation without running a finalizer (probed: heartbeats
  from a hanging route stop about a second after the client aborts, and no
  finalizer runs), so nothing told the actor.
- 2026-12-10: Fixed. The router sends the invocation itself: the
  `Idempotency-Key` header (else a fresh key) is the invocation's key; its
  end completes a Golem promise the router awaits, its elements go to a
  `ShemInbox` the router polls. Each poll tells the inbox the caller is
  there; with no poll for three seconds the inbox interrupts the
  invocation (a dropped stream interrupts it at once). A method that
  receives takes an NDJSON body read as it arrives (`{"argument": ...}`,
  then `{"element": ...}` lines; Golem's router streams request bodies,
  probed). `test.sh` checks `router-key`, `router-interrupt`,
  `router-interrupt-stream` and `router-receives`
  (`scripts/router-checks.mjs`); each failed against the previous router.
  Docs: website `providers/golem.md` (the caution replaced by what the
  router does), `providers/index.md` (table row, known bug removed),
  `guides/idempotency.md`, and the guide.
