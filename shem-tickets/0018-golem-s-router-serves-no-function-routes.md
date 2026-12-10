---
id: 18
title: "Golem's router serves no function routes"
state: open
kind: bug
area: [http, provider-golem]
assignee: unassigned
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 401]
resolution: null
closed_by: null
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
