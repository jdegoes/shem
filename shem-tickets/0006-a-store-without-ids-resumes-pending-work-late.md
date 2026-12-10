---
id: 6
title: "A Store without ids resumes pending work late"
state: open
kind: bug
area: [core, provider-sqlite, provider-cluster]
assignee: main-18
created: 2026-12-10
updated: 2026-12-10
decisions: [391]
resolution: null
closed_by: null
---

## Problem

On SQLite, a Store that cannot list its actors resumes their pending
requests when an actor is next used, not when its type is hosted; on
Cluster, unsent sends go out only when a message next reaches the actor
(website `providers/memory-sqlite.md`, `providers/cluster.md`, Limits).

## Expected

Pending work resumes when the provider starts, whatever the Store.

## Plan

Require or derive the ids, or record pending work where a restart finds
it.

## Done when

A restart test with an id-less Store sees pending requests and sends
resume without another message; the Limits bullets are removed.
