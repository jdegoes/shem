---
id: 133
title: "Is the drop order of a raced or interrupted durable call deterministic on replay?"
state: open
kind: test
area: [provider-golem]
assignee: unassigned
created: 2026-12-24
updated: 2026-12-24
decisions: [697]
resolution: null
closed_by: null
---

## Problem

Several of Shem's durable calls on Golem are raced, timed out or have their
fibers interrupted: sleeps and RPCs under `race` or `timeout`, and
`Fiber.interrupt`. Golem records the loser as `Cancelled`, but where that
entry falls among the run's other completions is up to the scheduler
(G69's fourth sighting, decision 697). So far each one has replayed fine,
but none is shown to be deterministic on replay.

The handoff lists the sites as src/shem-golem.ts lines 871, 3286, 3686,
4145, 4147, 5446 and 6603. Those are the lines on the branch before the
landing, so they must be found again.

Evidence: /Users/john/.tmp/coordinator/landing-32.md (the raced durable
call item), decision 697, G69.

## Expected

Every raced or interrupted durable call replays with the same order, or is
reworked to join rather than interrupt, as 697 did for a run's own loops.

## Plan

List every such site. For each, either show by a replay check that its
order is fixed, or make it a joined, stepped wait.

## Done when

- Every site is listed in shem-golem's README with its verdict.
- scripts-check gets a rule for the reworked form, with a mutant.
