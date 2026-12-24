---
id: 116
title: "Cluster: deploys-rolling's streamed watch can open after the push it must hear, and the guide never says a stream hears only what follows its opening"
state: closed
kind: bug
area: [provider-cluster, tests, docs]
assignee: agent (ticket 116, on main-18's word)
created: 2026-12-20
updated: 2026-12-24
decisions: []
resolution: fixed
closed_by: 3a1088f2
---

## Problem

`test/deploys-rolling.ts` (code/shem-cluster) fails under load with a lost
stream element, for example (ticket 32's ABBA run 4, branch, started
2026-12-20 08:58:08 at a 1-minute load of 5.18, width 8; log
/Users/john/.tmp/t32-env/abba/4-branch.log):

```text
k5's streamed watch (from compatible) heard {"elements":[200],"end":"ok 100"},
not {"elements":[100,200],"end":"ok 100"}
```

Main's code failed it the same way, on all 12 actors, in ticket 105's
width-4 A/B (2026-12-19 05:12; log
/Users/john/.tmp/t32-env/ticket105-ab/main-kept/deploys-rolling.log).

**Cause: the test's own race, not an element Shem loses.** For each actor
the test forks a streamed `watch()` from its own process, sleeps 300 ms,
and then calls `push({ x: 1 })`. The test app's `push` emits with
`emitFor` to `serving.watch`, the watch invocations the actor serves at
that moment (`test/deploys-app.ts`, the two `push` implementations). An
invocation that is not open yet is not among them, so it hears nothing
of that push. Under load the forked stream's invocation can open more
than 300 ms after the fork, after the push, and then it hears only the
element after the switch (200).

Evidence, beyond the failing runs:

- In the failing run only the streamed watch lost its element. k5's
  `watch` receipt, submitted before the fork, heard `[100, 200]`.
- A copy of the built test (dist only) whose streamed watch starts 1500
  ms after the fork, past the push, loses the first element on every
  one of the 12 actors, both codes: `[200]` for `[100, 200]` (compatible)
  and for `[1, 200]` (v1). The receipts still hear both. Log:
  /Users/john/.tmp/t32-env/diag-rolling.log.

**Doc gap.** The guide (code/shem/src/shem/README.md) defines `serving` as
"handles of my open invocations" and `emitFor(h, v)` as "emit an element
on another invocation I serve", but nowhere says that a streamed call
hears only the elements emitted after its invocation opens, and that
nothing emitted before is replayed to it.

## Fix

- The test waits for an observable "stream open" instead of a sleep: a
  method on the test app that answers how many `watch` invocations the
  actor serves (`Object.keys(serving.watch).length`, as
  `test/park-intercept.ts`'s `waiting` does), polled until both watches
  (the receipt's and the stream's) are served, and only then `push`.
- The guide says, where it describes streamed calls and `emit`/`emitFor`:
  a stream hears what is emitted on its invocation after the invocation
  opens; an element emitted before (to the invocations served then) is
  not replayed to it. The website's matching page likewise.

## Done when

- deploys-rolling waits on the served-watch count, and a mutant that
  starts the stream 1500 ms late (the reproduction above) is caught by
  its control ("the stream was not open before the push") rather than
  reported as a lost element.
- The guide and website state the rule above.
- deploys-rolling passes in three loaded runs of Cluster's suite (load 5
  to 8, width 8).

## Log

- 2026-12-22: diagnosis confirmed from the code alone (main at
  2a4f87a25b673d701d3964813e86edf3bf30cce6, no runs; approved by
  main-18). The test's race, as the Problem says; Shem keeps its
  documented model:
  - code/shem-cluster/test/deploys-rolling.ts:65-68: the streamed
    `watch()` forked, a 300 ms sleep, then `push`; nothing waits for the
    stream's invocation at the actor.
  - code/shem-cluster/test/deploys-app.ts:83 and :99: `push` emits on
    `Object.values(serving.watch)`, the invocations served in its turn.
  - code/shem/src/shem/internal/engine.ts:186: `serving` is built from
    the invocations present in the actor's state at that turn; one not
    yet applied is not there, and nothing emitted earlier is replayed.
  - code/shem-cluster/src/shem-cluster.ts:2167-2181 (`openCall`): each
    call from Effect code gets a fresh handle and its `Open` goes to that
    call's own `ShemCall` entity, through `ordered("c:<handle>")` (:742),
    which orders only sends with the same key; :2183 (`opened`) waits
    only for the `Open`'s handover; :1117-1141 (the entity's `Open`)
    saves the record, then :1097-1100 (`opening`) hands the `invoke` to
    the actor, a second stored message. Both hops are polled every 500 ms
    (:2412) and their writes wait up to 5 s for another process's lock
    (:2390), independently per call.
  - code/shem/src/shem/README.md:2822-2830: Shem keeps no order between
    messages, even from one sender to one actor.
  - The interleaving (k5, compatible): the stream's `Open` waits in
    storage; 300 ms later the push's two hops are quicker and its
    `invoke` reaches k5 first; push's turn emits 100 on the receipt's
    invocation only; the stream's invocation opens afterwards, with no
    100; after the switch `push({x:2})` emits 200 on both: the stream
    `[200]`, the receipt `[100, 200]` (submitted and awaited before the
    fork). Matches the 1500 ms reproduction and main's failure on all 12
    actors under ticket 105's load.
- 2026-12-22: fix written (branch `t116`, no runs; the mutant's run and
  the three loaded runs wait until ticket 32 is on main, main-18's
  ruling: no disk-heavy tests meanwhile, ticket 123).
  - deploys-app.ts: `watching` answers how many `watch` invocations the
    actor serves; `push` answers how many it emitted on.
  - deploys-rolling.ts: before the first push it asks `watching` every
    100 ms until 2, within `STREAM_OPEN_BOUND` (30 s: a call's two
    stored hops, polled every 500 ms, each write waiting up to 5 s), and
    fails by name past it, "the stream was not open before the push";
    the push's count is the control, failing with the same words when it
    is not 2. The 300 ms sleep is gone.
  - Mutant `SHEM_ROLLING_MUTANT=push-before-open`: the stream started
    1500 ms late (the reproduction) and the push sent after the old
    300 ms sleep. The stream started late alone is not a mutant this
    check can catch, since the check now waits for the stream to open,
    so it also restores the sleep; the push's count then catches it by
    name, not as a lost element.
  - The guide (Operations) and the website (Invocations, Handles and
    serving) say that a streamed call hears only what is emitted on its
    invocation after it opens, nothing before is replayed, and calls
    reach an actor in no set order, so a caller that must hear an
    element waits until the actor serves its invocation.
  - shem-cluster's typecheck (against the core built from this branch)
    and markdownlint pass.
- 2026-12-24: rebased onto main (c46f1e31, with ticket 32) as 3a1088f2;
  one conflict, in deploys-rolling.ts, resolved by keeping both sides:
  ticket 32's stream-end timing line (6bee5449) inside this ticket's
  `streamed` effect. Shem and Cluster build. Evidence:
  - Mutant `SHEM_ROLLING_MUTANT=push-before-open` (load 10.36): caught
    by name on the first actor, `k0: the stream was not open before
    the push: it emitted on 1 watch invocations, not 2`, exit 1, not a
    lost element. Log: /Users/john/.tmp/t116/mutant-push-before-open.log.
  - Three runs of Cluster's suite (`SHEM_TEST_WIDTH=8 nice -n 19 npm
    test`), each started at a 1-minute load of 5 to 8 with no added
    load. deploys-rolling passed in all three:
    - run 1, 2026-12-24 03:22:41, load 7.87: passed in 138.5 s; log
      /Users/john/.tmp/t116/run1.log.
    - run 2, 03:33:13, load 7.51: passed in 127.9 s; log
      /Users/john/.tmp/t116/run2.log.
    - run 3, 03:38:24, load 6.18: passed in 130.1 s; log
      /Users/john/.tmp/t116/run3.log.
  - Each suite run exited 1 on 12 to 14 other files (gates-derive,
    lease-lapse, sqlite-one-writer, ticket25, ticket30, shard-move,
    held-bound-http and others), with storage probes reporting a
    saturated store (for example ρ 0.98, "the storage hung"). That is
    the disk contention from another project's database tests, which
    tickets 105 and 123 already cover, not this ticket. Kept outputs:
    /Users/john/.shem-test-failures/test-2026-12-24T08-24-46-642Z-cpLRy1,
    /Users/john/.shem-test-failures/test-2026-12-24T08-34-03-616Z-ljEku3,
    /Users/john/.shem-test-failures/test-2026-12-24T08-39-14-453Z-qfvcMV.
  - The website's `npm test` (build and link check) passes: 42 pages,
    0 broken links. Log: /Users/john/.tmp/t116/website.log.
  - Closed: every Done-when item is met.
