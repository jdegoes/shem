---
id: 23
title: "Cloudflare's Worker serves no function routes"
state: closed
kind: bug
area: [http, provider-cloudflare]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 395, 402, 403, 404, 406]
resolution: fixed
closed_by: f678f29
---

## Problem

The Worker runs `Http.handler` (decision 402) but gives it only the
actors' definitions, so `/fn/<name>` answers 404 and `Http.provider`
pointed at the Worker cannot call a function. `Http.handler`, Cluster
runners and, since decision 404, Golem's router serve functions.

## Expected

The Worker serves `/fn/<name>` as `Http.handler` does: calls, streams,
receiving, keys and interruption, each call run in a function object so
it is kept as decision 395's calls are.

## Done when

`test/http-receipts.ts`'s `/fn/` checks pass against the Worker on
Miniflare, by hand and through `Http.provider`; they failed before.

## Log

- 2026-12-10: fixed. `host` builds the `functions` Layer with what it
  implements collected (as Golem's router lists its component's
  functions), and the Worker gives `Http.handler` a function for each,
  besides the actors' definitions, so it serves `POST /fn/<name>` with
  `Http.handler`'s own routes, statuses and wire. Each call runs in a
  function object of its own (`shem.fn/<digest of "http:<handle>">`):
  a new `/fncall` endpoint keeps the call as an actor's function call is
  kept (decision 395: stored until it has ended, run again from the
  watchdog alarm if an eviction cuts it off) and streams its answers
  back as NDJSON; elements (numbered) and interruption reach it by `/fn`;
  a request that goes away interrupts it. The caller's idempotency key
  is the call's. A name implemented from another definition than the
  actors call is not served (as `host` refuses it). No change to
  `Http.ts`. Test, failing before (every `/fn/` route 404) and passing
  after: `code/shem-cloudflare/test/ticket23-functions.mjs` (T23-CF1 by
  hand: a call, its key, an error, a stream, a function that receives,
  a bad element, 404, 400; CF2 through `Http.provider`; CF3 a function
  that receives streaming both ways at once; CF4 a caller going away
  interrupts the call in its object; CF5 a call whose function object is
  evicted mid-call runs again with its key).
