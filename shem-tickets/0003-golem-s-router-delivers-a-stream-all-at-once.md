---
id: 3
title: "Golem's router delivers a stream all at once"
state: closed
kind: bug
area: [provider-golem, http]
assignee: main-18
created: 2026-12-10
updated: 2026-12-10
decisions: [391, 396]
resolution: fixed
closed_by: 4417ea6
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

## Log

- 2026-12-10: Started. Checked whether Golem's router can stream at all: it
  can, both ways. A probe route answering four lines 1.5 s apart reached
  curl 1.5 s apart, and a request body sent a line every 1.5 s reached the
  router line by line while its response streamed back. Root cause: the
  router called the `ShemCall` waiter's `invoke`, which returns the
  elements with the end; a durable agent's stream (`ShemCall.stream`)
  does not pass to the router.
- 2026-12-10: Fixed. The router polls the call's inbox agent itself (every
  25 ms while elements arrive, backing off to 250 ms) and writes each
  element as an NDJSON line as it comes. `test.sh` checks
  `router-stream-live` (through `Http.provider`) and
  `router-stream-live-ndjson` (raw): the first element of a method that
  pauses three seconds arrives about three seconds before its end; both
  failed against the previous router (first element and end together,
  3.9 s in). Docs: website `providers/golem.md`, `providers/index.md`
  (table row, known bug removed), and the guide.
