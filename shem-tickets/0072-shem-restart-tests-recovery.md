---
id: 72
title: "shem restart tests recovery"
state: open
kind: feature
area: [core, provider-sqlite, provider-golem, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
---

## Problem

Durability is Shem's claim, and an agent should be able to test recovery on
demand, as `golem agent simulate-crash` lets it
(research/shem-cli-landscape.md, Patterns 9).

## Expected

With `shem serve` (ticket 56), `shem restart [--crash]` stops the provider
(abruptly with `--crash`: no finalizers, as a killed process) and starts a new
one over the same store, then reports what resumed (pending calls re-sent,
timers rearmed). On a Golem deployment, `shem restart <actor> <key> --crash`
passes through to `golem agent simulate-crash`. Cloudflare has no commandable
eviction: said as a limit.

## Plan

- An admin route on `serve` only, not on deployments' routers.

## Done when

- A test crashes `serve` mid-call and sees the call finish after restart;
  documented.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
