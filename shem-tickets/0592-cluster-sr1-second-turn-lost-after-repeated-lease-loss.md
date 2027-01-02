---
id: 592
title: "Cluster: SR1's second turn is never applied when the runner loses its shard again after taking it back"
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

Found on the branch of tickets 478, 554 and 310 (`ticket-554-310-478`,
d35979e3e). It failed twice in a row: once in Cluster's npm test, in
`self-retake-mutants.mjs`'s unmutated control, and once alone through
the runner. Both runs used ticket 86's SR1 (`test/self-retake.ts`, the
version from before ticket 582 moved it). Both failed the same way:

```text
the client heard each element once, in order
  [ 'x1000000', ... 'x1000000', - 'y1' ]
```

The client heard the first turn's 40 elements once each. It never heard
`y1`: the second turn was never applied (the tally stayed 40, where a
pass reaches 41). No element was heard twice. The diff's repeated lines
are the first turn's elements, which are all alike.

The alone run's trace (`/Users/john/.tmp/t127/evidence-592/branch.log`):

- The shard was let go and taken back as the test plans (12.5 s).
- Then the runner's writes of the actor were fenced: `~roomwait/<call>`
  and `srtap/arg:`, "after another runner took it over". The entity
  restarted twice.
- The runner's lease then lapsed 4 more times: "confirmed none of 300
  shard(s) within 3000 ms of its last refresh". "no heartbeat ... ended
  within 3000 ms" was logged 30 times, and a lock operation "timed out
  after 1s" 3 times. The call's entity had its writes fenced too
  (`~call/<call>/40` and `~call/<call>`).
- No commit failed in the run. No rollback was made and no connection
  was discarded: none of the log's lines say so. The path ticket 554
  changed (a failed commit's rollback) does not appear in it.

The passing runs, each once alone through the runner:

- main from before ticket 582's 3eedd4439 (`main.log`): 3 lapses,
  0 fences;
- main + 478 (`at-e78441795.log`): 1 lapse, 0 fences;
- main + 478 + 554 (`at-8026f160c.log`): 1 lapse, 0 fences.

Ticket 310's commits on top of those add only two test hooks, called
only when a test sets them. The failing alone run overlapped another
agent's suite, which took Cluster's lock as the land run released it.

Inference, not verified: under disk load the runner's lock operations
stall past the lease again after the take back, so the shard is lost
and taken back repeatedly. One restart loses the parked second turn,
and it is never applied. Whether main loses it too under the same load
is not known: main passed its one run, under less lapsing.

## To do

- Make the interleaving happen by latch, not by load: after the take
  back, hold the runner's lock operations past the lease again while
  the second turn is parked, so its writes are fenced and the entity
  restarts. Then check whether the second turn is applied, on main.
- Fix by the cause if main loses it. A call's turn must be applied once
  however often its shard is lost and taken back.

## Evidence

`/Users/john/.tmp/t127/evidence-592/`: `branch.log` (the failing alone
run), `main.log`, `at-e78441795.log` and `at-8026f160c.log`. The suite's
run is at `/Users/john/.tmp/t127/evidence-592/suite-cluster-test.log`.
