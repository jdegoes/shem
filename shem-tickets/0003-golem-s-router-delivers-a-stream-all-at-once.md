---
id: 3
title: "Golem's router delivers a stream all at once"
state: open
kind: bug
area: [provider-golem, http]
assignee: main-18
created: 2026-12-10
updated: 2026-12-10
decisions: [391]
resolution: null
closed_by: null
---

## Problem

A streaming method's elements arrive with its end through Golem's
router, because a durable agent's stream does not pass to the router
(website `providers/golem.md`).

## Expected

Elements arrive as they are emitted, as through `Http.handler`.

## Plan

First check whether Golem's router can stream at all. If so, stream
through it; if not, through another route (polling an element agent, as
receiving functions do). If no route works, close as `documented-limit`.

## Done when

`test.sh` sees a streaming method's first element before its end, or the
limit is documented on the Providers overview.
