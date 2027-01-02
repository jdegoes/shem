---
id: 618
title: "Golem: creations-check's answer-progress assumes its feed wrote every 100 ms, and under load it did not"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent-aaa7914e7a311b36e
created: 2027-01-02
updated: 2027-01-02
decisions: [1416]
resolution: fixed
closed_by: agent-aaa7914e7a311b36e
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

## Log

- 2027-01-02: fixed (decision 1416), on the coordinator's direction to
  fix every such feed in the setup checks at once. A grep of the setup
  part's 84 scripts for timers that feed a judged wait found three:
  - `creations-check`'s `answer-progress`, this ticket's failure: an
    answer not taken now fails only if `answerOwn` cut the wait under
    300 ms after the feed's last record;
  - `creations-check`'s `signal-progress`, its early branch (ticket 607
    fixed only the later one): an abort within the 1.2 s fails only if
    it came under 300 ms after the feed's last record before it;
  - `bounded-quiet-check`'s `quiet-moving`, whose file grows every
    0.5 s: a cut fails it only if it came under 2 s after the feed's
    last append.

  Each is judged by its feed's progress, not by the wall: the answer
  comes, and the feed stops, once the feed has written records spanning
  the case's time. A cut under the bound after the feed's last record
  fails at once. A later one was right, the feed having stalled, and the
  sample goes on from the feed's next record, waiting on the feed with
  no count; a feed that never writes again is stopped as hung by the
  silence guard, named in the line said before the wait. A first draft
  retried a stalled sample up to five times; the coordinator rejected
  it, since a retry loop turns load into passes. Each fixed block has a
  mutant that cuts while the records still come: `signal-blind`
  (`ownSignal` blind to its own records), the existing `answer-fixed`,
  and `quiet-total` (`bounded.mjs --quiet` as a total timer, run on a
  copy of it). `judged-unread` has `ownDeadline` judge without reading
  what its feed wrote.
  `bounded-quiet-check` now runs with `--mutants` in setup. The other
  timers found (`creations-check`'s `more` feed of others' records,
  `run-agents-check`'s heartbeat mutant, `server-capture`'s idle child)
  feed nothing a verdict is judged from.
  Rows: `creations-check --mutants` (14 mutants caught),
  `bounded-quiet-check --mutants`, core's exit-output and conflict gates
  with `--mutants`, Golem's gen-try gate, the setup part, markdownlint
  and check-landing.
