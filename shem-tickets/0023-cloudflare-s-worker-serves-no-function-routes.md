---
id: 23
title: "Cloudflare's Worker serves no function routes"
state: open
kind: bug
area: [http, provider-cloudflare]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 402, 404]
resolution: null
closed_by: null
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
