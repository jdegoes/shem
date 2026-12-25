---
id: 140
title: "A function call made again with the key its caller gave runs again"
state: closed
kind: bug
area: [core, provider-cloudflare, provider-cluster, provider-golem, docs]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-25
decisions: [714, 721, 780]
resolution: "Absorbed into ticket 118 by decision 780"
closed_by: a96760c8
---

## Problem

Decision 714 makes a key the caller gives one call per (actor, method,
key) within the receipt retention, on every provider, for actor
methods. Ticket 126 froze its scope there. A function call made again
with the key its caller gave still runs again: on memory and SQLite
(`Fn.client` in process), over `Http.handler`'s `/fn/<name>`, on
Cluster, on the Cloudflare Worker and on Golem's worker pool.

Evidence: core's test/same-key.ts and the providers' same-key tests
check only actor methods; nothing keeps a function call's end by its
key. A function has no state to keep the record in, so the record needs
a home of its own on each provider (the store on memory and SQLite, the
Cluster entity or a keeper, the Worker's object, a Golem keeper).

## Expected

A function call made again with the key its caller gave, within the
receipt retention, is the same call as the first: it attaches while
the first runs, and hears its kept end after. Or the guide names
functions as an exception, with the reason, and John agrees.

## Plan

Ask John whether functions keep the law. If they do, keep each
function call's end by (function, key) where the provider keeps
function calls now, and add the same checks as test/same-key.ts's SK1
and SK2 for a function, on every provider, each with a mutant.

## Log

- 2026-12-25: Absorbed into ticket 118 by decision 780, which makes every
  call at most once per idempotency key, given or derived.
