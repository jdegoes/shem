---
id: 500
title: "Cluster: a caller record that heard its end drops a later run's answers without stopping the run"
state: closed
kind: bug
area: [provider-cluster]
assignee: agent-459
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: cannot happen (shown by a test)
closed_by: agent-459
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
- 2027-01-01: agent-459: it cannot happen on the path that reaches a
  caller's record. Only calls one per key answer a record: a call from
  Effect code with no key runs in its caller's process (`throughTable`,
  `launch.ts`), and an actor's record hears the actor, not a run. A call
  one per key records its end in its function's table (`Ended`) before
  the end goes to its caller. So the `Run` delivered again claims the
  key, finds the end kept, and is answered from the table without
  running. RAE2 (`test/run-after-end-keyed.ts`, new; `T27_LOG_KEYED` in
  `ticket27-runner.ts`) kills a runner right after the commit that saves
  a run's end toward a caller's record. On the survivor the call's claim
  was answered `kept`, and nothing ran again. The test fails first on
  code that lets it happen: mutant `kept-runs-again` runs the call again
  on a kept claim, and the batch catches it in RAE2's liveness only ("a
  call one per key ran again after its caller's record heard its end").
  One path is left open, filed as ticket 505 (unverified). If the
  table refuses the `Ended` write, the caller hears `Unconfirmed`, and
  the key stays marked running at the call's entity. A runner that dies
  before the `Run` is answered would then run the call again unheard.
