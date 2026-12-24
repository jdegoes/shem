---
id: 131
title: "A Golem router call costs about 500 ms for a 100 ms method"
state: open
kind: feature
area: [provider-golem]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-24
decisions: []
resolution: null
closed_by: null
---

## Problem

Measured by ticket 32's agent: a Shem HTTP call through the Golem router
takes about 500 ms for a method that runs 100 ms.

- About 110 ms is the awaited inbox claim before the send. It might be
  pipelined with the send (unverified).
- 100 to 250 ms is the poll backoff hearing the end late (`answering`:
  `next = got ? 25 : min(POLL_MAX, wait * 2)`).
- A per-call-inbox build did the same call in 259 ms.

Evidence: the handoff in /Users/john/.tmp/coordinator/landing-32.md (the
router round-trip item), and the throughput and latency parts of
/Users/john/.tmp/t32-env/landing/full-main-1.log.

## Expected

A router call costs the method's time plus a measured, explained overhead.

## Plan

Time each leg of one call (claim, send, run, poll) from the router's trace.
Try a pipelined claim and an end that wakes the poll, and keep only what
holds every router law.

## Done when

- Each leg is measured and recorded in a decision.
- Any change keeps the latency and throughput parts passing, with a
  before-and-after table run alone.
