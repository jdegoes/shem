---
id: 494
title: "Golem: the shared part's other wall timeouts, bounded net of their own creations"
state: open
kind: bug
area: [provider-golem, tests]
assignee: null
created: 2027-01-01
updated: 2027-01-01
decisions: [1081]
resolution: null
closed_by: null
---

## Problem

Ticket 467 bounded the waits that failed in its evidence net of
Golem's creation of their own agents (decision 1081,
`scripts/creations.mjs`). These were DR-8 to DR-12,
`actor-fn-dispatch-stall`, `end-parity`, `golem-calls-cli`,
`http-trigger-at` and `await-dropped`. About 240 other
`AbortSignal.timeout` and `until` bounds in the shared part's scripts
still count Golem's creation time as their own, and fail in the same
way when Golem creates slowly under load (ticket 492).

## Plan

- For each, name the agents its wait makes or waits on, and bound it
  with `ownSignal` or `untilOwn`. One that cannot name its agents keeps
  its bound, unchanged (decision 1081).
- No bound is raised, and nothing emulates around Golem.

## Done when

- Every wait in the shared part's scripts that waits on its own router
  request is bounded net of its own creations, and the shared part
  passes on a fresh server.

## Log

- 2027-01-01: filed from ticket 467 (agent a823), its frozen scope's
  remainder.
