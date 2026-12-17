---
id: 71
title: "Timed triggers can be listed and cancelled"
state: open
kind: feature
area: [core, http, provider-memory, provider-sqlite, provider-cluster, provider-cloudflare, provider-golem, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
---

## Problem

`trigger --at` (and `triggerAt`) cannot be undone: the timer is kept by the
provider with no id the caller sees.

## Expected

A timed trigger answers its 202 with a timer id (a header and the body), `shem
calls` (ticket 67) lists timers, and `shem timers cancel <id>` (a route, `POST
/timers/<id>/cancel`) drops one that has not fired; one that fired is said to
have.

## Plan

- Ids are the provider's timer ids, opaque; each provider can find and drop
  its own.
- Client API too: `Fn.client(F).triggerAt` and actors' `triggerAt` return the
  id (a breaking change: decide whether to add a new method instead).

## Done when

- Property suite: a cancelled timer never fires, on every provider;
  documented.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
