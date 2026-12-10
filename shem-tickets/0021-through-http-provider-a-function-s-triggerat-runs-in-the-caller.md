---
id: 21
title: "Through Http.provider a function's triggerAt runs in the caller's process"
state: open
kind: bug
area: [http, durability]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 397, 402]
resolution: null
closed_by: null
---

## Problem

`Http.provider` has no `triggerFunction`, so `Fn.client(F).triggerAt`
through it falls back to a fiber sleeping in the caller's process: a
restart before its time loses the call. Every provider now keeps it
(decisions 397, 400, 401, 402), so this is a difference.

## Expected

Through `Http.provider`, a function's `triggerAt` is kept by the server
until the call has ended, as on the server's own provider.

## Plan

Add a route to `Http.handler` (for example `POST /fn/<name>/at`, with
the time, the argument and the key) that hands the call to the server
provider's `triggerFunction`; have `Http.provider` offer
`triggerFunction` through it; serve it on every router.

## Done when

A test triggers a call through `Http.provider`, stops the client, and
sees the server run it once with its key at its time, on every server.
