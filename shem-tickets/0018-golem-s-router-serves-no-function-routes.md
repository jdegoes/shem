---
id: 18
title: "Golem's router serves no function routes"
state: closed
kind: bug
area: [http, provider-golem]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 401, 404]
resolution: fixed
closed_by: df3e2c3
---

## Problem

`Http.handler` serves functions at `/fn/<name>` (calls, streams,
receiving, keys, interruption). Golem's `ShemHttp` router serves only
actor routes, so `Http.provider` pointed at it cannot call a function.
The `/fn/` checks of `test/http-receipts.ts` were left out of
`shem-golem/scripts/http-receipts.mjs` for this reason.

## Expected

The router serves `/fn/<name>` as `Http.handler` does.

## Done when

`http-receipts.mjs` runs the `/fn/` checks too, by hand and through
`Http.provider`, and they pass; they failed before.

## Log

- 2026-12-10: fixed. The router serves `POST /fn/<name>` for each
  function its component serves (its `functions` Layer's, at the top, as
  a worker finds them; built aside to list them), sending the call to a
  `ShemFunction` worker with a reply-to of a Golem promise and the call's
  inbox, as an actor's call goes: JSON, or NDJSON for one that streams or
  receives (its body NDJSON, elements to the call's input agent); 404 for
  a name it does not serve, 400 for an argument refused; the caller's
  idempotency key is the call's; a caller that goes away interrupts it
  through the input agent (the inbox's watch, actor "" for a function).
  A function's other routes go in `functionRoute`, beside the call
  (ticket 21's). `http-receipts.mjs` has `router-fn-routes` (by hand: a
  function that receives and streams, 404, 400, the key),
  `router-fn-provider` (`Fn.client` through `Http.provider`) and
  `router-fn-interrupt`; each failed before (404) and passes.
