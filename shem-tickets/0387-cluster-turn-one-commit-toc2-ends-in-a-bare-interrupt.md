---
id: 387
title: "Cluster: turn-one-commit's TOC2 ends in a bare interrupt, its runner's close past its deadline"
state: open
kind: bug
area: [provider-cluster, tests]
assignee: unassigned
created: 2026-12-30
updated: 2026-12-30
decisions: [867]
resolution: null
closed_by: null
---

## Problem

`test/turn-one-commit.ts`'s TOC2 ("Cluster on SQLite: a function run's
`~applied/` mark as it takes is made with another write, never alone")
sends a stream through an actor into a function run on a SQLite-backed
Cluster. It has twice ended with a bare interrupt that names nothing:

- s324a, 2026-12-30: `Cause([Interrupt(2657)])`. Its fixed 120 s
  timeout fired after a 77 s silence, and its runner's close passed its
  15 s deadline. Forty unlocked repeat runs were loading the machine.
  This was first logged under ticket 85.
- t315-land9, 2026-12-30: `Cause([Interrupt(2538)])` about 60 s in,
  unmutated, in the turn-one-commit batch's TOC2 control. The runner's
  close then passed its deadline while releasing its shards (15000 ms).
  TOC2 had passed 30 s earlier in the TOC1 control's run of the same
  file. The logs are `/Users/john/.tmp/t126-logs/t315-land9/`
  (`cluster-test.log`, `toc-evidence/`).

Inference, unverified: a function run cut off mid-stream, perhaps when
its shard's lease lapsed while the event loop was blocked. If so, it is
of the same family as tickets 317 and 384 (a starved event loop).

## Expected

TOC2 passes. When it cannot, it fails in words naming what it waited on
and what it last saw, never a bare interrupt.

## Plan

1. TOC2's timeout and interrupt fail in words naming what it waited on
   and what it last saw, as DR-10 does, and its 120 s bound is derived.
   This step was ticket 85's (the coordinator, 2026-12-30).
2. With those words, find the cause, and fix it or file it where it
   belongs.

## Done when

- TOC2 fails only in named words, and the known-fail entry below is
  tightened to them (step 1), then removed once the fault is fixed.

## Known failure

Listed in the Cluster known-fail list for TOC2 only, matching the bare
interrupt (`Cause\(\[Interrupt\(\d+\)\]\)`) for now, by its words only
(decision 867): any other failure of the file holds.

## Log

- 2026-12-30: filed by the coordinator's ruling after t315-land9's
  hold, the second bare interrupt in two days; ranked with tickets 384
  and 317.
