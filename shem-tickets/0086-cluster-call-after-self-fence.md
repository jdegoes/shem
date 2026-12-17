---
id: 86
title: "A Cluster call may not recover after its runner fences itself"
state: open
kind: bug
area: [provider-cluster]
assignee: unassigned
created: 2026-12-17
updated: 2026-12-17
decisions: [391]
resolution: null
closed_by: null
---

## Problem

`held-bound-http` HB-CH1 (a plain call, not a receipt) hits its fixed 2-minute
timeout under the full suite, in the full run and in the grouped rerun. Both
logs show the single runner fencing its own entities ("wrote … after another
runner took it over", "Defect in entity, restarting"), with heartbeat and
shard-lock unhealthy lines. It predates the receipt-retention branch: five
kept logs from 2026-12-16 show it.

Hypothesis (unverified): the starved runner loses its shard lock and takes it
back under a new epoch; the restarted entity never re-parks the 40 × 1 MB turn
the check waits on, so the call never finishes.

## Expected

A call survives its runner losing and retaking its shards: it finishes with
its one answer (or its typed failure), exactly once, as on every other
provider. A hang is a bug.

## Plan

Reproduce deterministically (force a shard-lock loss and retake mid-call),
confirm or refute the hypothesis, fix the recovery, and check it with a mutant.

## Done when

- The cause is proven and fixed, with a deterministic check and a mutant.
- HB-CH1 passes 20 of 20 runs under the full suite's load.
