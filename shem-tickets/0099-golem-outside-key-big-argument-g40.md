---
id: 99
title: "Golem: read an outside retry's key for an argument over 1 MiB once Golem serves it (G40, G50)"
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-17
decisions: [503, 544]
resolution: null
closed_by: null
---

## Problem

A TODO for a Golem bug and a missing feature (decision 503). An outside
retry (the CLI's `--idempotency-key`, or the REST API with the same key)
runs its call once only if the waiter (`outsideKey` in
`src/shem-golem.ts`) can read the caller's idempotency key. The guest has no
host call for it (G50, a feature request), so the waiter reads it from the
invocation context's attributes, else from its own oplog through the REST
API. Golem 1.6.4's oplog page leaves out an entry over 1 MiB, and its route
for one entry answers 404 (G40). So for an argument that big the key goes
unread: the miss is logged and, traced, counted in the log
`outside-key-unread`, and the call runs with a fresh key, so its retry runs
it again.

What users see: an outside call whose argument is over 1 MiB, retried with
the same idempotency key, runs twice.

## Done when

- Golem serves the entry (G40 fixed) or a host call for the invocation's
  idempotency key (G50), and `outsideKey` reads it there.
- `outside-retry.mjs`'s `outside-retry-big-argument` passes with one run and
  no longer prints its skip line naming G40.
