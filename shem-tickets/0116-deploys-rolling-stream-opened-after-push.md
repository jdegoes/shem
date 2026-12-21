---
id: 116
title: "Cluster: deploys-rolling's streamed watch can open after the push it must hear, and the guide never says a stream hears only what follows its opening"
state: open
kind: bug
area: [provider-cluster, tests, docs]
assignee: unassigned
created: 2026-12-20
updated: 2026-12-20
decisions: []
resolution: null
closed_by: null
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
