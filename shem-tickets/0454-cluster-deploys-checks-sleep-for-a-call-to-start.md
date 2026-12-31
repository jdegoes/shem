---
id: 454
title: "Cluster: deploys' C5 and deploys-rolling's control wait on a sleep or on placement for a call to start, and fail under load"
state: closed
kind: test
area: [provider-cluster, tests]
assignee: agent-459
created: 2026-12-31
updated: 2026-12-31
decisions: []
resolution: fixed
closed_by: agent-459
---

## Problem

In full443-f1 (ticket 443's run of Cluster's `npm test` at width 28,
2026-12-31, load 16 to 18, the store saturated: ρ 0.99, about 4.5
commits/s), two checks outside ticket 443's twenty failed on their own
timing, not on what they check:

- `test/deploys.ts` C5 (`removedMethod`): after
  `Actor.client(Holder)().viaHold.submit()` it sleeps 300 ms, then
  deploys the code without `hold`, and expects the request to end
  "unavailable (ran): no such method hold". It heard
  "unavailable (not run): no such method hold": under load the request
  had not begun when the deploy came. That is a sleep standing for "it
  has started", the shape ticket 116 removed from deploys-rolling.
- `test/deploys-rolling.ts`'s control, "both codes answered while both
  ran", read twelve answers of `compatible` and none of `v1`: every
  actor was placed on the runner in this process, the v1 child runner
  holding none of their shards yet.

Both passed in the width-4 runs of the same build. The log is
`/Users/john/.tmp/t127/rows/full443-f1-test.log`, and the kept
failures are in
`~/.shem-test-failures/test-2026-12-31T18-57-12-176Z-e4m28x`.

## Expected

Each check waits on the state it needs, not on time: C5 until the
request's invocation of `hold` has begun (asked of the actor, within a
bound that fails by name), deploys-rolling until both runners hold
their shards as assigned (`shardsShared`) before the actors are placed.

## Plan

- C5: wait for `hold`'s invocation to be served, as deploys-rolling
  waits for `watching` (ticket 116), with a named bound.
- deploys-rolling: place the actors once `shardsShared` holds for both
  runners, or pick their keys by the assignment.

## Done when

- Both checks wait on state, their controls kept, and pass at width 28
  under load with no bound raised.

## Log

- 2026-12-31: filed from ticket 443's run full443-f1, ranked right
  after ticket 443 (the agent): both fail Cluster's suite at width 28
  under load.
- 2026-12-31: closed (agent-459) for C5; deploys-rolling's control
  split to ticket 465. C5's 300 ms sleep is gone: the deploy comes once
  the holder's request of `hold` has begun on "h", a latch `hold`'s
  start sets (`holdBegun`, `holdBegunAfter` in `test/deploys-app.ts`,
  on no clock, within a 30 s bound that fails by name), then a call of
  "h" answered after the turn that opened it. Mutant batch
  `test/ticket454-mutants.mjs` (in `npm test`): `wait-removed` (the
  latch and that call removed) is caught by C5, failing exactly it,
  "an actor's open request of it"; its self-test on C1 is not caught.
  deploys-rolling already waited on `shardsShared` before placing its
  actors, so its failure needs its cause found first: ticket 465.
  Tests: `deploys`, `deploys-rolling` and `protocol-boundary` through
  Cluster's runner (20 oks), `properties-deploys` (2), the batch with
  `--check`, core's `mutant-check.mjs`, `exit-output-gate.mjs` and
  `conflict-gate.mjs` with `--mutants`.
