---
id: 5
title: "HTTP serves less than the client API"
state: open
kind: bug
area: [http, provider-cluster]
assignee: main-18
created: 2026-12-10
updated: 2026-12-10
decisions: [391]
resolution: null
closed_by: null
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
