---
id: 67
title: "shem calls lists pending and kept calls"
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

Nothing answers "did my trigger run" or "when will this `--at` fire":
submitted receipts, triggered calls and timers are kept by the provider and
invisible (the CLI QA of 2026-12-16). Restate and DBOS list invocations
(research/shem-cli-landscape.md). Ticket 32 notes receipts are kept for ever.

## Expected

`shem calls [<actor> [<key>]] [--json]` lists kept calls: submitted (handle,
method, status, idempotency key, started, ended), triggered and timed (due
time), and an actor's open calls; filters by state. A route serves it
(admin-gated as ticket 65).

## Plan

- A provider capability over each store; Golem through its agents' state;
  Cloudflare per object (so per actor, unless an index as ticket 65).
- Coordinate with ticket 32 (how long receipts are kept) so the listing and
  the retention agree.

## Done when

- Property suite and test/cli.ts coverage as for ticket 66; documented.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
