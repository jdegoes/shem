---
id: 499
title: "Cluster: ticket27 sometimes ends a call interrupted whose run was on a runner still alive"
state: closed
kind: bug
area: [provider-cluster, tests]
assignee: agent-459
created: 2027-01-01
updated: 2027-01-01
decisions: [1084]
resolution: fixed (the check)
closed_by: agent-459
---

## Problem

`test/ticket27.ts` fails now and then with "Fwd aN.relay, not on r1,
ended interrupted": a call whose run was on a runner that was not
killed heard interruption, not its run's result. Seen on main's code 1
of 10 runs (ticket 477's fix disabled in the build, load 11 to 17),
and in runs with ticket 477's fix.

In one traced run (`/Users/john/.tmp/agent-459/t477/ticket27-stop-trace.log`,
run 2, with the output `ticket27-with-fix-run2.log` beside it) the call
`a4`'s run was on r0 (elements `r0:...`), its function entity took an
end on r1 (so the entity was on r1 while r0's run went on), and its
actor ended the request interrupted, as for a later run heard, before
any stop made by ticket 477's fix. Unverified: whether the call's shard
moved between the two surviving runners while the run went on (a lease
lapsed under load, say), and whether interruption is then an answer the
check should accept.

## Expected

A call whose runner lives is heard as its one run, or the check says
why interruption is a correct answer there.

## Plan

- Trace the shard moves and the function entity's runs for such a call.
- Decide whether the check or the code is wrong.

## Done when

- The cause is shown by a test, and fixed, with a mutant caught.

## Log

- 2027-01-01: filed by agent-459 from ticket 477.
- 2027-01-01: the check was wrong, not the code. Effect Cluster's
  assignment (`HashRing.getShards`) caps each runner's share at the
  shards over the runners, so when r1 or r2 of three leaves, the cap
  rises and a few shards move between the two that stay. Over 40
  kills of port blocks from 20000, 0 to 11 of the survivors' 200
  shards moved, 5.5 on average. In the traced run, `a4`'s actor was on
  r0 and its function's run 0 on r0 (elements 1 to 3 heard). The
  function entity then took the actor's end on r1, where its run 1
  ran, whose elements the actor heard as a later run: interruption,
  as decision 462 gives for a runner's death.
  - Fix (decision 1084): ticket27 reads the shards of each call's
    messages at the kill (`shardsNaming`, `ticket27-diagnose.ts`) and
    the shards that move between the runners that stay (`movedAmong`,
    `shards.ts`, the same ring `shardsShared` waits on). It accepts
    interruption of a call not on the killed runner only where one of
    its shards moved, and says so. Any other end fails in the old
    words, with the call's shards and the moves named.
  - Mutant (`test/ticket27-mutants.mjs`, new, in `test:steps`):
    `run-again-every-element`, a run numbering each element as a later
    run, fails exactly ticket 27's liveness ("ended interrupted (its
    shards").
  - Fail-first (`/Users/john/.tmp/agent-459/t499/batch-ff.out`, each
    run's output beside it): ticket27 run 20 times under Cluster's
    lock, each run judged by the new control and by the old one from
    the same output. The old control failed 3 of 20 (`Fwd a1.relay`
    twice, `Fwd a5.relay` once, each interrupted); the new one failed
    none. Each of the 3 had a shard that moved between the runners that
    stayed as the killed one left (for example `default:165` from r0 to
    r1 as r2 left), the interruption the new control accepts.
