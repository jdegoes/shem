---
id: 592
title: "Cluster: SR1's call ends without its second turn's element when the runner loses its shard again after taking it back"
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
`y1`, the second turn's element; the call ended without it 60 s later,
and the tally then reached 41 (see the log below). No element was heard
twice. The diff's repeated lines
are the first turn's elements, which are all alike.

The alone run's trace (`code/shem-cluster/evidence/ticket-592/sr1-branch.log.gz`):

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
and taken back repeatedly. Across a restart the parked second turn's
element is lost, and the call ends without it. Whether main loses it
too under the same load is not known: main passed its one run, under
less lapsing.

## To do

- Make the interleaving happen by latch, not by load: after the take
  back, hold the runner's lock operations past the lease again while
  the second turn is parked, so its writes are fenced and the entity
  restarts. Then check whether the second turn is applied, on main.
- Fix by the cause if main loses it. A call's turn must be applied once
  however often its shard is lost and taken back.

## Evidence

In `code/shem-cluster/evidence/ticket-592/`:

- `sr1-branch.log.gz`: the failing alone run;
- `sr1-main.log.gz`, `sr1-at-e78441795.log.gz` and
  `sr1-at-8026f160c.log.gz`: the passing runs;
- `suite-step38.txt.gz`: the suite's failing control, step 38 of
  Cluster's npm test.

## Log

- 2027-01-01: was the second turn answered? The coordinator's rule: if
  the client heard it accepted and it was then lost, this is a write
  answered ok and lost, never listed as known, and it holds the
  landing. If the client was still waiting, it is a hang. From the
  test (`self-retake-run.ts`) and the log:
  - The second turn is an element the client writes into its open
    streaming call (`{ element: { count: 1 } }`). The call answers an
    element only with what the turn emits, here `y`. There is no
    per-element acknowledgement, so the client never hears the turn
    accepted. What it hears is `y` or the call's end.
  - The turn was received and parked ("parked 1") before the loss.
  - The client read 40 lines (the first turn's elements) by 17.8 s,
    then nothing for 60.2 s. At 78.0 s a 41st line came, and the
    reading loop ended. That loop ends only with 41 lines and the
    tally at 41, so the second turn's `add` was then computed.
  - The 41st line was not an element: the elements were the 40 `x`
    alone, with no `y1`. So it was the call's end. Its contents
    (success, failure or interruption) are not in the log, because
    the test prints none of it.
  - So the turn was applied (the tally 41) and the client heard the
    call end without the turn's element. If that end was a success, an
    emitted element was lost from a call answered ok. If it was an
    interruption, the client heard the outcome unknown, which the
    streaming calls' law allows, and the failure is SR1's expectation
    that the call goes on.
  - Which it was is not in the log. A fail-first by latch has to print
    the end. The coordinator rules on whether the landing waits.
