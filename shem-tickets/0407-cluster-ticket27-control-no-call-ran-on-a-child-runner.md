---
id: 407
title: "Cluster: ticket27's control finds no call ran on a child runner under saturated storage"
state: in-progress
kind: bug
area: [provider-cluster, tests]
assignee: agent-ae3e45c1ff0b4a32a
created: 2026-12-30
updated: 2026-12-31
decisions: [867, 874, 972]
resolution: null
closed_by: null
---

## Problem

In ticket 315's landing run t315-land16 (2026-12-30, under the suite
lock), ticket27's liveness check failed in a way no known-fail entry
names:

```text
AssertionError: the control: no call ran on a child runner (r0:44148d1b:1,
r0:200992b8:1, r0:7f9826ab:1, r0:53bc7f1c:1, r0:660b345e:1,
r0:282d5b88:1, r0:22dbe684:1, r0:18b6c68a:1, , , , , , , , )
```

Every call that ran ran on r0, the runner that does not die, so the test
never reached the crash it tests. The section's storage probe read
"saturated" (median commit 692 ms, worst 3895 ms), Shard lock storage was
"unhealthy" for 1.1 s at the start, and the file's longest silence was
63.8 s. Ticket 315 changes only the mutant batches' tree copy, not Cluster
or this test. The logs are in `/Users/john/.tmp/t126-logs/t315-land16/`
(`cluster-test.log`, `cluster-judge4.log`).

It belongs with tickets 310 (a crash test's control never reaches its kill
point) and 325 (a runner holds none of its assigned shards): runners
starved under saturated storage, so the calls never land on the runner
the test kills.

Unverified: whether the child runners held no shards when the calls were
sent (ticket 325's way, cut short before its own gate), or held them and
the calls still went to r0.

## Expected

The control places calls on a child runner in every run, or fails naming
why it could not (for example, the child holding no shards), so a starved
run is told apart from a routing fault.

## Known failure

Listed under decision 874 while this ticket is open, by its exact words
only: Cluster's known-fail list names ticket27's liveness check with "the
control: no call ran on a child runner". Any other failure of ticket27
holds.

## Done when

- ticket27's control reaches a child runner in full runs, or names its
  cause; the exception and its entry come off Cluster's known-fail list.

## Log

- 2026-12-30: filed from t315-land16 (the coordinator: a new ticket in the
  310 and 325 family, listed by its exact words while open).
- 2026-12-31: read from t315-land16's logs before any change (agent
  ae3e45; `/Users/john/.tmp/t126-logs/t315-land16/cluster-test.log`,
  lines 901 to 929). Liveness bug or a test needing progress under
  load: not determinable from these logs. What they do show:
  - The premise is narrower than filed. The control's list has 8 `r0:`
    elements then 8 blanks. The first 8 are the calls of the function
    from Effect code (`c0` to `c7`), which run in the caller's own
    process by design (`test/ticket27.ts`'s header), so they can never
    reach a child. Only the 8 actor calls (`a0` to `a7`) can.
  - Those 8 actor calls ended with no element, not hung: the wait
    before the control counts a call done once it has an element or an
    end, and its own failure ("some calls had no element") and its
    `NO ELEMENT` diagnosis are absent. The test's own call gate (at
    least 120 s) cannot have cut them: the whole file ran 72.4 s. How
    they ended (interrupted, failed, `Unavailable`) is printed only
    after the kill, which never came, so it is not in the log.
  - The shard gate passed (its words are absent), so r1 and r2 held
    their assigned shards when the calls began: not ticket 325's way (a
    runner holding none).
  - The storage was saturated: the probe's 61 commits, median 692 ms,
    worst 3895 ms, rho 0.99, E 33609 ms a commit; 28 files at once.
    The children log only their listening and r2's shard-lock health
    (unhealthy 23:16:33.950, recovered 23:16:34.955), then nothing.
  - Inference, unverified: an actor call's first element waits on 8
    commits and 4 hops (`gates.ts`'s FIRST_PATH); at about 33.6 s a
    commit, the provider's fixed first-call bound (about 37 s, then
    `Unavailable NotStarted`, `shem-cluster.ts`) answers long before
    the test's wider gate, so the calls end and the control reads that
    as "no call ran on a child runner". Ticket 310 (crash tests on an
    idle machine) is the same family in outcome only.

  So the next failure decides it: on branch t407 the control now says
  each call's end in its message (after the unchanged words, so the
  known-fail entry still matches only this way), and prints the file's
  record (`diagnose`) for the first actor call that ended with no
  element. An end of `Unavailable` at the provider's bound is progress
  under load; a failure or interrupt of another kind, or a call open
  with its run saved, is a bug. 407 stays open and listed until then.
- 2026-12-31: the first-call bound the inference names is the
  provider's runtime semantics, not a test timer (the coordinator,
  correcting an earlier note that put it in ticket 405's class).
  `startBoundOf` in `shem-cluster.ts` ends a call from Effect code that
  no `ShemCall` entity opened `Unavailable` (`NotStarted`) after
  `START_LAG_FACTOR` (2) times the sharding intervals: 37 s under
  `shardingDefaults`, relative to the configuration. That is a defined,
  lawful outcome. So if the next failure shows the actor calls ending
  `Unavailable` at that bound, 407's fix is in the control: it counts a
  lawful `Unavailable` end as one of the outcomes it allows, and keeps
  the bug cases (another failure, an interrupt, a call still open with
  its run saved). Ticket 405 (test checks sized by the clock) does not
  cover it.
