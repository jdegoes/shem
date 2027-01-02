---
id: 618
title: "Golem: creations-check's answer-progress assumes its feed wrote every 100 ms, and under load it did not"
state: open
kind: bug
area: [provider-golem, tests]
assignee: agent-aaa7914e7a311b36e
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: null
closed_by: null
---

## Problem

F4's retake of the `closing-ignored` mutant (ticket 118) held in its
setup part. `creations-check` failed there:

> answer-progress: an answer 1.2 s in, its own agents logging every
> 100 ms, not taken: no answer within 300 ms of the last progress of its
> own agents (6 records of its own agents, the last 340 ms before)

`answer-progress` feeds records of the call's own agents from a
`setInterval` of 100 ms. It then asks `answerOwn` to take an answer that
comes 1.2 s in, with a 300 ms bound on progress. The check assumes the
feed wrote every 100 ms. Under load it did not: its last record came
340 ms before `answerOwn`'s verdict, so `answerOwn` was right to end the
wait. The code under test kept its rule, and it is the check that fails.
This is the same flaw ticket 607 fixed in `signal-progress`, which judged
from a fixed 1,200 ms and not from the records actually written.

The same setup also failed `signal-progress`. That is ticket 607's
failure: F4's tree predates 607's fix, and it gets the fix when it
rebases.

The code is the same on main (`scripts/creations-check.mjs`, the
`answer-progress` block).

## Plan

- Record when the feed last wrote (`lastWrite`), as 607 did for
  `signal-progress`.
- When the answer is not taken, fail only if `answerOwn` ended the wait
  less than 300 ms after the last record written. A longer gap is the
  feed's stall, not a fault in `answerOwn`. That sample gives no verdict
  and is taken again, a few times at most, each retry said.
- Add a mutant that cuts the wait while the records still come (a bound
  of its own under 300 ms), and check that the fixed rule catches it.

## Evidence

- `code/shem-golem/evidence/ticket-618/f4-rr2-setup.out.gz`: the setup
  part's output from F4's retake (t126-logs/t489/f4-rr2).
