---
id: 25
title: "Through Http.provider an actor's triggerAt waits in the caller"
state: open
kind: bug
area: [core, http, provider-cluster, provider-cloudflare, provider-golem]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 405]
resolution: null
closed_by: null
---

## Problem

Through `Http.provider`, an actor method's `triggerAt` sleeps in the
caller's process until the time, then sends the call
(`code/shem/src/shem/Http.ts`). If the caller stops before then, the
call is lost. On every provider used directly, and since decision 405
for a function's `triggerAt` over HTTP, the server keeps a triggered
call until it has run.

## Expected

An actor's `triggerAt` through `Http.provider` is kept by the server:
the caller may stop at once and the call still runs once, with its key,
at its time.

## Plan

Add a route for a triggered actor call (for example the method's route
with `Prefer: respond-async` and a `Trigger-At` header, as functions
use), served by `Http.handler` through its provider's own `triggerAt`,
and by Cluster's runners, the Cloudflare Worker and Golem's router;
have `Http.provider` send it.

## Done when

A test triggers an actor call through `Http.provider`, stops the client,
and sees the server run it once with its key at its time, on every
server.

## Log

- 2026-12-10: opened while fixing ticket 21 (decision 405), which keeps
  a function's `triggerAt` on the server but not an actor's.
