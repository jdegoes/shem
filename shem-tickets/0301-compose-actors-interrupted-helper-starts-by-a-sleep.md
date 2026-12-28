---
id: 301
title: "compose-actors' interrupted helper takes a 20 ms sleep to mean the call has started"
state: open
kind: test
area: [core, tests]
assignee: unassigned
created: 2026-12-28
updated: 2026-12-28
decisions: []
resolution: null
closed_by: null
---

## Problem

`code/shem/test/compose-actors.ts` (line 54 at origin/main 084afdd00)
has a helper, `interrupted`, that sleeps 20 ms to mean "the call has
started" and then interrupts it. On a loaded machine the interrupt can
land before the call starts, and a check built on it can then pass
without testing the interruption it names. Found by ticket 299's grep
of core's tests for orders set by sleep margins (2026-12-28); a
different shape from 299's (a start, not an order of ends), so not
fixed there.

## Expected

The helper interrupts a call only once the call is known to have
started, by state (a latch its part opens when it starts), not after a
fixed sleep.

## Plan

- Give `interrupted` a latch its part opens on starting; interrupt
  after the latch, not after a sleep.
- Look for other checks in `compose-actors.ts` that take a sleep for a
  start.

## Done when

- Each check that interrupts a started call waits for its start by a
  latch, with a mutant that interrupts before the start and is caught
  in the check's own words.

## Log

- 2026-12-28: filed from ticket 299's grep.
