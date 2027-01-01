---
id: 500
title: "Cluster: a caller record that heard its end drops a later run's answers without stopping the run"
state: open
kind: bug
area: [provider-cluster]
assignee: unassigned
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: null
closed_by: null
---

## Problem

Ticket 477 stopped a function call's run that runs again after an
actor's request heard the call's end. A caller's record (`CallHead`,
`src/shem-cluster.ts`) returns at once for any answer once its head
holds the end (`if (head.end !== undefined) return Effect.void`), so a
run again after the record heard the end would go on unheard the same
way. Unverified: whether a run again can reach a caller's record after
its end (the record's call and its `Run` end together, or not).

## Expected

A later run of a call whose caller heard the end is stopped, whoever
the caller is.

## Plan

- Make a run again after a caller record's end, as `run-after-end.ts`
  does for an actor, and see whether it is stopped.

## Done when

- Either a test shows it cannot happen, or the stop is made there, with
  a test that fails first and a mutant caught.

## Log

- 2027-01-01: filed by agent-459 from ticket 477.
