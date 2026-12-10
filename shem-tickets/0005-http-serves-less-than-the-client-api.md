---
id: 5
title: "HTTP serves less than the client API"
state: closed
kind: bug
area: [http, provider-cluster]
assignee: main-18
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 398]
resolution: fixed
closed_by: c87c464
---

## Problem

`Http.provider` offers no `create`, receipts or receiving methods
(website `providers/index.md`), and Cluster does not serve receiving
methods over HTTP (`providers/cluster.md`, Limits).

## Expected

Every client operation works through HTTP, on every provider that serves
it.

## Plan

Add routes for create, receipts and receiving methods to `Http.handler`
and `Http.provider`, and serve them from Cluster.

## Done when

The providers property suite runs create, receipts and receiving through
`Http.provider` instead of leaving them out; the docs' exclusions are
removed.

## Log

- 2026-12-10: in progress. `Http.handler` serves the rest of the client
  API: `POST /<actor>` creates (200 `{ key }`),
  `POST /<actor>/<key>/<method>/receipts` submits (202 with the receipt),
  `.../receipts/<handle>` attaches; a method or function that receives
  reads its body as NDJSON lines while the answer streams back (a line
  that is no element ends it with a defect naming it). Cluster's runners
  answer through `Http.handler`, so they serve it too.
- 2026-12-10: fixed. `Http.provider` creates, submits, attaches and
  streams a receiving call's elements as its request's body (`duplex:
  "half"`); `Provider.attach` takes the receipt's actor id. Tests that
  failed before: `test/http-receipts.ts` (HR1 to HR3), the providers
  property suite's `create`, `submit`/`attach` and `feed` ops on
  `Http.provider`, `test/http-client.ts` HC1, and Cluster's
  `test/ticket5.ts`. The Cloudflare Worker and Golem router do not serve
  the routes yet: ticket 15.
