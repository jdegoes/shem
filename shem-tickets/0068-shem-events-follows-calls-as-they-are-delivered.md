---
id: 68
title: "shem events follows calls as they are delivered"
state: open
kind: feature
area: [core, http, provider-cloudflare, provider-golem, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
---

## Problem

Watching an interaction is how one debugs actors; `wrangler tail`, `golem
agent stream` and `convex logs` do it (research/shem-cli-landscape.md,
Patterns 6). Shem has `ShemProvider.events` (every wire delivered,
process-wide) but only in process, and empty where a provider does not
observe.

## Expected

`shem events [<actor> [<key>]] [--json]` prints each wire as it is delivered
(init, invoke, call, element, end), one JSON line each, until stopped. In
process and against `shem serve` it reads `events`; over `--url`, an NDJSON
route (`GET /events`, admin-gated) serves it; for Cloudflare and Golem
deployments, where `events` is empty, it passes through to `wrangler tail` and
`golem agent stream`, mapped to the same lines where it can.

## Plan

- New route streaming `events` as NDJSON with filters.
- Cloudflare: emit the same events as structured logs from the object so
  `wrangler tail --format json` carries them; Golem: likewise through the
  agent's log stream.

## Done when

- A test follows events while calls run in process, over `serve`, and on
  Miniflare; documented, with each provider's source.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
