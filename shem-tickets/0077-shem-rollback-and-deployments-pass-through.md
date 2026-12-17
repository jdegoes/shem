---
id: 77
title: "shem rollback and shem deployments pass through to the platform"
state: open
kind: feature
area: [provider-cloudflare, provider-golem, docs]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: [495]
resolution: null
closed_by: null
---

## Problem

Both deploy targets keep versions and can roll back (`wrangler
versions`/`deployments`/`rollback`; Golem's `--revision`), each spelt
differently (research/shem-cli-landscape.md, Patterns 7).

## Expected

`shem deployments cloudflare|golem` lists deployments and `shem rollback
cloudflare|golem [to]` rolls back, passing through to the platform, with
Shem's own steps where needed (Golem: moving agents back is not possible past
a snapshot change; say so).

## Plan

- After tickets 75 and 76.

## Done when

- Tested where the platform's local tooling allows (Golem's local server);
  documented.

## Log

- 2026-12-16: proposed in research/shem-cli-roadmap.md, accepted for
  write-up by John (decision 495).
