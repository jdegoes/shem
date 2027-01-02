---
id: 607
title: "Golem: creations-check's signal-progress judges the abort from a fixed 1,200 ms, not from the last record written"
state: closed
kind: bug
area: [provider-golem, tests]
assignee: agent-aaa7914e7a311b36e
created: 2027-01-02
updated: 2027-01-02
decisions: []
resolution: fixed
closed_by: agent-aaa7914e7a311b36e
---

## Problem

Ticket 578's live take, requeued by agent-aaa7914e on 2027-01-02 (tree
`/Users/john/.tmp/t578`, b87a4d39d), held in Golem's setup part, before
the suite lock:

```text
not ok - creations: signal-progress: aborted 1476 ms in, under 300 ms
  after its own records stopped
```

`scripts/creations-check.mjs`'s signal-progress case feeds a request's
own records every 100 ms (`setInterval`) for 1.2 s, then stops, and
expects `ownSignal(300, own)` to abort 300 ms after the records stop.
It fails an abort that comes before `1_200 + 300` ms from its start.
But the records stop at the last write the interval made, not at
1,200 ms. Under load a `setInterval` of 100 ms fires late and skips
beats, so the last record can be written well before 1,200 ms. An abort
300 ms after that record is correct, yet it reads as early. Inference,
not shown by a trace: here the last write was at about 1,176 ms or
before.

Ticket 578 does not reach this check (it changed how scripts call the
Golem CLI, and the gates that read them). Ticket 496 names the case, but
not this failure.

Kept: `code/shem-golem/evidence/ticket-607/setup.out.gz` (the setup
part's output).

## Expected

The case judges the abort from the time of the last record it actually
wrote: not aborted while records come, aborted no sooner than 300 ms
after the last one, and within `HANG` of it.

## Done when

- signal-progress measures from its last write, with a mutant that
  aborts early (for example a 100 ms signal) still caught.
- The setup part passes it.

## Log

- 2027-01-02: filed by agent-aaa7914e, from ticket 578's requeued take:
  an untracked failure in code the ticket does not reach.
- 2027-01-02: fixed by agent-aaa7914e. signal-progress notes the time of
  each record it writes and fails an abort under 300 ms after the last
  one, not one under 1,500 ms from its start. New mutant `signal-short`
  (`ownSignal` at a third of its bound) is caught, by the abort while
  records still come. A mutant aimed at the 300 ms floor itself would
  be caught only by chance (the signal polls every 250 ms), so none was
  added. Rows: creations-check and `--mutants`, the exit-output and
  conflict gates with `--mutants`, gen-try (Golem), markdownlint,
  check-landing.
