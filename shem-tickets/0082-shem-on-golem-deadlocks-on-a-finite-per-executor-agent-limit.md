---
id: 82
title: Shem on Golem deadlocks on a finite per-executor agent limit
state: open
kind: bug
area: [provider-golem]
assignee: unassigned
created: 2026-12-16
updated: 2026-12-16
decisions: []
resolution: null
closed_by: null
---

## Problem

On a Golem plan with a finite `max_concurrent_agents_per_executor`, an
agent that awaits another agent keeps its concurrency slot, and nothing
detects the cycle. With the limit at 16, all 16 concurrent chains of a
probe with no Shem code hung; at 64, none did (`scripts/stall-repro.mjs`).
Shem's Golem provider holds such chains: a router awaiting an actor or an
inbox, and a function's worker awaiting its input agent. Golem's side is
filed as G37.

Evidence, the chain shapes and the proposed mitigations:
`research/golem-slot-deadlock.md`.

## Expected

Shem's calls on Golem complete, or end `Unavailable`, whatever the plan's
agent limit, with no chain of awaited calls holding slots that its own
callees need.

## Plan

Designed by a fresh agent after the receipt-retention and unmovable-agents
merges, from the mitigations in `research/golem-slot-deadlock.md`: no
awaited call from inside an invocation to an agent that may need a slot
(if a promise wait frees the slot), and the function's input agent made
with its worker.

## Done when

- The repro runs Shem's own chains through the provider's router at a
  limit equal to a test's concurrency and requires answers, with a mutant
  that restores an awaited call.
- `code/shem-golem/README.md` and the website's Golem page say how Shem
  behaves under a finite agent limit.
