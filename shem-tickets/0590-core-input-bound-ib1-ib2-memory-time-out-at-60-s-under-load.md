---
id: 590
title: "Core's input-bound IB1 and IB2 (memory) timed out at their fixed 60 s under load"
state: closed
kind: test
area: [shem, tests]
assignee: agent-459
created: 2027-01-01
updated: 2027-01-01
decisions: []
resolution: fixed
closed_by: agent-459
---

## Problem

In core's `npm test` (step 47, `node test/run.mjs`), `test/input-bound.ts`
failed two of its nine checks. The run was ticket 581's landing run at
3dce1fadc, about 22:22 on 2027-01-01, with a machine load average
of about 26 to 30:

```text
not ok - IB1 memory: a caller in Effect code sending to an actor whose
  turns wait takes no more from its input once the actor holds 10,000
  of it
  Cause([Fail(TimeoutError: Operation timed out after '1m')])
not ok - IB2 memory: through an actor relaying to an actor, every
  stream holds at most 10,000 unapplied, both ways
  Cause([Fail(TimeoutError: Operation timed out after '1m')])
```

IB3 to IB9 passed in the same file, and the runner's line reads
"FAILED: exited with an error (171.1 s, CPU 66.2 s, longest silence
61.7 s)". The bound is the file's own wall of 60 seconds for each
check (`check`, `Effect.timeout(..., "60 seconds")`). It is not a
judgement of progress. In ticket 563's run an hour earlier, on the same
machine, the file passed in 93.8 s.

## Unverified

- Whether IB1 and IB2 were still progressing, slowly, at 60 s, or had
  stopped. The output says neither. A hang here would be ticket 111's
  law broken, so the check should say which of the two it saw.

## To do

Judge IB1 and IB2 by progress, not by a fixed wall, as ticket 457 did
for Cluster's checks. When they fail, they should say how much was
taken and how far the actor had got.

## Evidence

- `code/shem/evidence/ticket-590/input-bound.log.gz`: the file's whole
  output, from the runner's kept failure folder.

## Log

- 2027-01-01: filed by agent-a19f, from 581's landing run: a failure no
  ticket tracked. 581's change (`longFetch`'s choice by runtime) does
  not reach the memory provider that IB1 and IB2 use.
- 2027-01-01: agent-459: fixed in the check, judged by progress, with
  no raised bound. `check` no longer wraps each body in a fixed
  `Effect.timeout(..., "60 seconds")`. It fails only once what the
  check is heard by (how many elements the caller took from its input,
  and how many it read of the output, kept in `heard` by `fed` and by
  IB8's body) has not changed for `STALLED` (60 s). Its failure says
  both counts ("made no progress for 60 s: the caller took N from its
  input and read M of the output"). A slow run that goes on passes; a
  stopped one says where it stopped.
  - Fail-first (`/Users/john/.tmp/agent-459/t590/ff/`): the test
    process was starved of CPU, stopped 90 ms of each 100 by SIGSTOP
    and SIGCONT, until IB2's verdict. The old file failed IB2 with
    "Operation timed out after '1m'". The new file passed IB1, IB2 and
    IB3 under the same starvation ("took 40002 unread; then 30000 in
    order" for IB2).
  - New mutant `read-never-wakes` in `input-bound-mutants.mjs`: a
    caller's read no longer tells the turns waiting for its room, so
    the call stops once the bound is held. The progress guard catches
    it ("made no progress"), with its exact set on record (IB1 to IB6
    and IB9). The batch passes exactly.
